import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { enforceAccountQuota } from "@/lib/abuse-controls";
import { ApiError, badRequest, editConflict, forbidden, notFound } from "@/lib/api/errors";
import {
	makePreview,
	noteCoreInclude,
	noteDetailInclude,
	refreshNoteLinks,
	replaceNoteTags,
	resolveLiveWikilinks,
	serializeNote,
} from "@/lib/notes";
import {
	filterReferencesForRecipient,
	noteAccessFor,
	ownerSelect,
	resolveFolderAccess,
	resolveNoteAccess,
	sharedItemIds,
	type AccessRole,
	type SharedAccessOption,
} from "@/lib/sharing";
import { normalizeTagName, normalizeTagNames } from "@/lib/tags";
import { parseWikilinkTargets } from "@/lib/wikilinks";
import type { z } from "zod";
import type { NoteListQuery, noteCreateSchema, noteUpdateSchema } from "@/lib/validation";

/**
 * Note operations shared by the REST API (`/api/v1/notes`) and the MCP tools. Every query is scoped by
 * `userId`; a note owned by someone else is indistinguishable from a missing one. The exceptions are notes
 * shared with the caller (docs/sharing.md): `getNote`, `getNoteReferences`, `updateNote` and `createNote` honour
 * shares only when passed `allowShared: true`, which routes do for browser sessions only (never tokens or MCP).
 */

export type NoteCreateInput = z.output<typeof noteCreateSchema>;
export type NoteUpdateInput = z.output<typeof noteUpdateSchema>;

const FOREIGN_FOLDER = "Choose a folder belonging to your account.";
const NOTE_NOT_FOUND = "Note not found.";
/** The only fields an `edit` recipient may change (`expectedVersion` is a precondition, not a change). */
const RECIPIENT_EDITABLE_FIELDS = new Set(["title", "contentMarkdown", "expectedVersion"]);

const untitled = (title: string) => title.trim() || "Untitled note";

/** One page of the user's notes, most recently updated first. */
export async function listNotes(userId: string, query: NoteListQuery) {
	const where: Prisma.NoteWhereInput = {
		userId,
		archivedAt: query.view === "archived" ? { not: null } : null,
		...(query.view === "pinned" ? { isPinned: true } : {}),
		...(query.folderId ? { folderId: query.folderId } : {}),
		...(query.tag ? { noteTags: { some: { tag: { userId, normalizedName: normalizeTagName(query.tag) } } } } : {}),
	};
	const [cursorNote, rows] = await Promise.all([
		query.cursor
			? prisma.note.findFirst({ where: { ...where, id: query.cursor }, select: { id: true } })
			: Promise.resolve(true),
		prisma.note.findMany({
			where,
			...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
			take: query.limit + 1,
			orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
			select: {
				id: true,
				folderId: true,
				title: true,
				preview: true,
				isPinned: true,
				archivedAt: true,
				createdAt: true,
				updatedAt: true,
				folder: { select: { id: true, name: true } },
				noteTags: { select: { tag: { select: { id: true, name: true } } } },
			},
		}),
	]);
	// A cursor that is not one of this user's notes in this filter is rejected rather than silently ignored.
	if (!cursorNote) throw badRequest("Invalid cursor for this note list.");
	const page = rows.slice(0, query.limit);
	return {
		notes: page.map(({ noteTags, ...note }) => ({
			...note,
			title: untitled(note.title),
			tags: noteTags.map(({ tag }) => tag),
		})),
		nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
	};
}

/** Lightweight id/title/folder list of active notes, ordered by title (used for the sidebar tree). */
export async function listNoteTree(userId: string, query: { cursor?: string; limit: number }) {
	const where = { userId, archivedAt: null } satisfies Prisma.NoteWhereInput;
	if (query.cursor && !(await prisma.note.count({ where: { ...where, id: query.cursor } }))) {
		throw badRequest("Invalid cursor for the note tree.");
	}
	const rows = await prisma.note.findMany({
		where,
		...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
		orderBy: [{ title: "asc" }, { id: "asc" }],
		take: query.limit + 1,
		select: { id: true, title: true, folderId: true, isPinned: true },
	});
	const page = rows.slice(0, query.limit);
	const shared = await sharedItemIds(userId, { noteIds: page.map((note) => note.id) });
	return {
		notes: page.map((note) => ({ ...note, title: untitled(note.title), isShared: shared.has(note.id) })),
		nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
	};
}

/** Core note fields plus the owner's public profile, for `access.owner`. */
function noteInclude() {
	return { ...noteCoreInclude(), user: { select: ownerSelect } } satisfies Prisma.NoteInclude;
}

type OwnerProfile = { id: string; email: string; name: string | null };

/**
 * Shapes a note for the caller: adds `access` ({ role, owner }) and, for a recipient who cannot see the note's
 * folder (the note was shared on its own), hides that folder's name.
 */
function presentNote<T extends { user?: OwnerProfile; folder: { id: string; name: string } | null }>(
	note: T,
	access: { role: AccessRole; folderVisible: boolean },
) {
	const { user, ...fields } = note;
	return {
		...fields,
		folder: access.folderVisible ? fields.folder : null,
		access: { role: access.role, owner: user ?? null },
	};
}

/**
 * The note with its body, folder, tags, `version` and `access`. Links are resolved separately
 * (`getNoteReferences`).
 */
export async function getNote(userId: string, id: string, options: SharedAccessOption = {}) {
	const note = await prisma.note.findFirst({
		where: options.allowShared ? { id } : { id, userId },
		include: noteInclude(),
	});
	const access = note && (await noteAccessFor(userId, note, options));
	if (!note || !access) throw notFound(NOTE_NOT_FOUND);
	return { ...presentNote(serializeNote(note), access), referencesLoaded: false };
}

const BACKLINK_LIMIT = 100;

/** References of a note owned by `ownerId`, resolved against the owner's notes; null if not theirs. */
async function loadNoteReferences(ownerId: string, id: string, activeOnly = false) {
	const note = await prisma.note.findFirst({
		where: { id, userId: ownerId, ...(activeOnly ? { archivedAt: null } : {}) },
		select: {
			contentMarkdown: true,
			incomingLinks: {
				where: { sourceNote: { userId: ownerId, archivedAt: null } },
				take: BACKLINK_LIMIT,
				orderBy: { id: "asc" },
				select: { sourceNote: { select: { id: true, title: true, updatedAt: true } } },
			},
		},
	});
	if (!note) return null;
	const { wikilinks } = await resolveLiveWikilinks(ownerId, { contentMarkdown: note.contentMarkdown, wikilinks: [] });
	return {
		wikilinks,
		backlinks: note.incomingLinks.map((link) => link.sourceNote),
		backlinksLimited: note.incomingLinks.length === BACKLINK_LIMIT,
	};
}

/**
 * Outgoing [[wikilinks]] (resolved against current titles) and up to 100 backlinks from active notes. Links of a
 * shared note resolve against the owner's notes, and a recipient only sees links to notes they can also open.
 */
export async function getNoteReferences(userId: string, id: string, options: SharedAccessOption = {}) {
	const own = await loadNoteReferences(userId, id);
	if (own) return own;
	const access = options.allowShared ? await resolveNoteAccess(userId, id, options) : null;
	if (!access || access.role === "owner") throw notFound(NOTE_NOT_FOUND);
	const references = await loadNoteReferences(access.ownerId, id, true);
	if (!references) throw notFound(NOTE_NOT_FOUND);
	return { ...references, ...(await filterReferencesForRecipient(userId, access.ownerId, references)) };
}

async function findOwnedNote(ownerId: string, id: string) {
	const note = await prisma.note.findFirst({ where: { id, userId: ownerId }, include: noteInclude() });
	return note ? serializeNote(note) : null;
}

/**
 * Creates a note. A caller-chosen UUID `id` makes creation idempotent: retrying returns the existing
 * note with `created: false` instead of a duplicate. With `allowShared`, a note created in a folder shared with
 * the caller with `edit` is owned by the folder owner (and counts against their quota); tags are then refused.
 */
export async function createNote(userId: string, input: NoteCreateInput, options: SharedAccessOption = {}) {
	if (options.allowShared && input.folderId) {
		const access = await resolveFolderAccess(userId, input.folderId, options);
		if (access && access.role !== "owner") return createNoteInSharedFolder(userId, access, input);
	}
	const { note, created } = await insertNote(userId, input);
	return { note: presentNote(note, { role: "owner", folderVisible: true }), created };
}

async function createNoteInSharedFolder(
	userId: string,
	access: { role: AccessRole; ownerId: string },
	input: NoteCreateInput,
) {
	if (access.role !== "edit") throw forbidden("You can only view this folder.");
	if (input.tags.length) throw forbidden("Only the folder's owner can tag notes.");
	const { note, created } = await insertNote(access.ownerId, input);
	if (!created) {
		// An idempotent replay may only return a note this caller can open.
		const existingAccess = await noteAccessFor(userId, note, { allowShared: true });
		if (!existingAccess) throw new ApiError(409, "conflict", "A conflicting record already exists.");
		return { note: presentNote(note, existingAccess), created };
	}
	const visible = await filterReferencesForRecipient(userId, access.ownerId, note);
	return { note: presentNote({ ...note, ...visible }, { role: "edit", folderVisible: true }), created };
}

/** Inserts a note owned by `ownerId`, with links resolved against the owner's notes. */
async function insertNote(ownerId: string, input: NoteCreateInput) {
	if (input.id) {
		const existing = await findOwnedNote(ownerId, input.id);
		if (existing) return { note: existing, created: false };
	}
	await enforceAccountQuota(prisma, ownerId, "note");
	const createData: Prisma.NoteCreateInput = {
		...(input.id ? { id: input.id } : {}),
		user: { connect: { id: ownerId } },
		...(input.folderId ? { folder: { connect: { id: input.folderId, userId: ownerId } } } : {}),
		title: input.title,
		contentMarkdown: input.contentMarkdown,
		preview: makePreview(input.contentMarkdown),
	};
	try {
		if (!input.contentMarkdown && !input.tags.length) {
			// A blank note has no tags, links or backlinks, so only the folder and owner need to be read back.
			const created = await prisma.note.create({
				data: createData,
				include: { folder: { select: { id: true, name: true } }, user: { select: ownerSelect } },
			});
			return { note: { ...created, tags: [], wikilinks: [], backlinks: [] }, created: true };
		}
		const include = { ...noteDetailInclude(ownerId), user: { select: ownerSelect } } satisfies Prisma.NoteInclude;
		const note = await prisma.$transaction(async (transaction) => {
			const created = await transaction.note.create({ data: createData, select: { id: true } });
			if (input.contentMarkdown) await refreshNoteLinks(transaction, ownerId, created.id, input.contentMarkdown);
			if (input.tags.length) await replaceNoteTags(transaction, created.id, ownerId, input.tags);
			return transaction.note.findFirstOrThrow({ where: { id: created.id, userId: ownerId }, include });
		});
		return { note: await resolveLiveWikilinks(ownerId, serializeNote(note)), created: true };
	} catch (error) {
		if (input.id && error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
			// A concurrent retry with the same id won the race; return its note if it is ours.
			const existing = await findOwnedNote(ownerId, input.id);
			if (existing) return { note: existing, created: false };
		}
		if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
			throw badRequest(FOREIGN_FOLDER);
		}
		throw error;
	}
}

export interface NoteUpdateResult {
	id: string;
	updatedAt: Date;
	/** Incremented whenever the title or body is saved. */
	version: number;
	archivedAt?: Date | null;
	tags?: Array<{ id: string; name: string }>;
	wikilinks?: Array<{ rawTargetTitle: string; targetNoteId: string | null; targetTitle: string | null }>;
}

/**
 * Partially updates a note: rename, edit body, move (`folderId`, null = unfiled), replace tags, pin, or
 * archive/unarchive. Returns the id, new timestamp, `version` and only the derived data that changed.
 *
 * Saving `title` or `contentMarkdown` increments `version`. With `expectedVersion`, the write is conditional on the
 * note still being at that version (checked atomically in the UPDATE); otherwise nothing is written and the call
 * fails with `409 edit_conflict`.
 *
 * With `allowShared`, an `edit` recipient may change only the title and body (403 for anything else, and for
 * `view` recipients); links are then maintained against the owner's notes.
 */
export async function updateNote(
	userId: string,
	id: string,
	input: NoteUpdateInput,
	options: SharedAccessOption = {},
): Promise<NoteUpdateResult> {
	try {
		// Owners (the common case) pay nothing for sharing: the owner-scoped write either succeeds or finds nothing.
		return await applyNoteUpdate(userId, id, input);
	} catch (error) {
		if (!options.allowShared || !(error instanceof ApiError && error.status === 404)) throw error;
	}
	const access = await resolveNoteAccess(userId, id, options);
	if (!access || access.role === "owner") throw notFound(NOTE_NOT_FOUND);
	if (access.role !== "edit") throw forbidden("You can only view this note.");
	const restricted = Object.entries(input).some(
		([field, value]) => value !== undefined && !RECIPIENT_EDITABLE_FIELDS.has(field),
	);
	if (restricted) throw forbidden("Only the note's owner can move, tag, pin or archive it.");
	const result = await applyNoteUpdate(access.ownerId, id, input, true);
	if (result.wikilinks) {
		result.wikilinks = (
			await filterReferencesForRecipient(userId, access.ownerId, { wikilinks: result.wikilinks, backlinks: [] })
		).wikilinks;
	}
	return result;
}

/** Applies an update to a note owned by `ownerId` (`activeOnly`: only while not archived, for recipients). */
async function applyNoteUpdate(
	ownerId: string,
	id: string,
	input: NoteUpdateInput,
	activeOnly = false,
): Promise<NoteUpdateResult> {
	const textChanged = input.title !== undefined || input.contentMarkdown !== undefined;
	const updateData: Prisma.NoteUpdateInput = {
		...(textChanged ? { version: { increment: 1 } } : {}),
		...(input.title !== undefined ? { title: input.title } : {}),
		...(input.contentMarkdown !== undefined
			? { contentMarkdown: input.contentMarkdown, preview: makePreview(input.contentMarkdown) }
			: {}),
		...(input.folderId !== undefined
			? { folder: input.folderId ? { connect: { id: input.folderId, userId: ownerId } } : { disconnect: true } }
			: {}),
		...(input.isPinned !== undefined ? { isPinned: input.isPinned } : {}),
		...(input.archived !== undefined ? { archivedAt: input.archived ? new Date() : null } : {}),
	};
	const scope = { id, userId: ownerId, ...(activeOnly ? { archivedAt: null } : {}) } satisfies Prisma.NoteWhereInput;
	// The version precondition is part of the UPDATE's WHERE, so a concurrent save cannot slip in between.
	const where = {
		...scope,
		...(input.expectedVersion !== undefined ? { version: input.expectedVersion } : {}),
	} satisfies Prisma.NoteWhereUniqueInput;
	const select = { id: true, updatedAt: true, archivedAt: true, version: true } satisfies Prisma.NoteSelect;
	const withArchive = (note: {
		id: string;
		updatedAt: Date;
		archivedAt: Date | null;
		version: number;
	}): NoteUpdateResult => ({
		id: note.id,
		updatedAt: note.updatedAt,
		version: note.version,
		...(input.archived !== undefined ? { archivedAt: note.archivedAt } : {}),
	});
	let linksChanged = false;

	try {
		// Moves, pins and archives touch one row, so they skip the transaction and the pre-read.
		if (input.contentMarkdown === undefined && input.tags === undefined) {
			return withArchive(await prisma.note.update({ where, data: updateData, select }));
		}

		const note = await prisma.$transaction(async (transaction) => {
			const existing = await transaction.note.findFirst({
				where: scope,
				select: { contentMarkdown: true, version: true },
			});
			if (!existing) return null;
			if (input.expectedVersion !== undefined && existing.version !== input.expectedVersion) throw editConflict();
			if (input.tags !== undefined) {
				const currentTags = await transaction.noteTag.findMany({
					where: { noteId: id },
					select: { tag: { select: { normalizedName: true } } },
				});
				const previous = currentTags.map(({ tag }) => tag.normalizedName).sort();
				const next = normalizeTagNames(input.tags).map(normalizeTagName).sort();
				if (JSON.stringify(previous) !== JSON.stringify(next))
					await replaceNoteTags(transaction, id, ownerId, input.tags);
			}
			if (input.contentMarkdown !== undefined) {
				const previous = parseWikilinkTargets(existing.contentMarkdown).sort();
				const next = parseWikilinkTargets(input.contentMarkdown).sort();
				linksChanged = JSON.stringify(previous) !== JSON.stringify(next);
				if (linksChanged) await refreshNoteLinks(transaction, ownerId, id, input.contentMarkdown);
			}
			const updated = await transaction.note.update({ where, data: updateData, select });
			const tags =
				input.tags !== undefined
					? await transaction.noteTag.findMany({
							where: { noteId: id },
							select: { tag: { select: { id: true, name: true } } },
						})
					: undefined;
			return { ...updated, tags: tags?.map(({ tag }) => tag) };
		});

		if (!note) throw notFound(NOTE_NOT_FOUND);
		const result = withArchive(note);
		if (input.tags !== undefined) result.tags = note.tags;
		if (linksChanged && input.contentMarkdown !== undefined) {
			result.wikilinks = (
				await resolveLiveWikilinks(ownerId, { contentMarkdown: input.contentMarkdown, wikilinks: [] })
			).wikilinks;
		}
		return result;
	} catch (error) {
		if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
			// The update matched nothing: the note is not the user's, its version moved on, or the folder is foreign.
			const current = await prisma.note.findFirst({ where: scope, select: { version: true } });
			if (!current) throw notFound(NOTE_NOT_FOUND);
			if (input.expectedVersion !== undefined && current.version !== input.expectedVersion) throw editConflict();
			throw badRequest(FOREIGN_FOLDER);
		}
		throw error;
	}
}

/** Archives (reversible soft delete) or restores a note. */
export async function setNoteArchived(userId: string, id: string, archived: boolean) {
	const { id: noteId, updatedAt, archivedAt } = await updateNote(userId, id, { archived });
	return { id: noteId, updatedAt, archivedAt: archivedAt ?? null };
}

/** Irreversibly deletes an archived note. Exposed to browser sessions only, never to API tokens. */
export async function deleteNotePermanently(userId: string, id: string) {
	const result = await prisma.note.deleteMany({ where: { id, userId, archivedAt: { not: null } } });
	if (!result.count) throw notFound("Archived note not found.");
	return { deleted: true as const };
}
