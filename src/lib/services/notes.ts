import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { enforceAccountQuota } from "@/lib/abuse-controls";
import { badRequest, notFound } from "@/lib/api/errors";
import {
	makePreview,
	noteCoreInclude,
	noteDetailInclude,
	refreshNoteLinks,
	replaceNoteTags,
	resolveLiveWikilinks,
	serializeNote,
} from "@/lib/notes";
import { normalizeTagName, normalizeTagNames } from "@/lib/tags";
import { parseWikilinkTargets } from "@/lib/wikilinks";
import type { z } from "zod";
import type { NoteListQuery, noteCreateSchema, noteUpdateSchema } from "@/lib/validation";

/**
 * Note operations shared by the REST API (`/api/v1/notes`) and the MCP tools. Every query is scoped by
 * `userId`; a note owned by someone else is indistinguishable from a missing one.
 */

export type NoteCreateInput = z.output<typeof noteCreateSchema>;
export type NoteUpdateInput = z.output<typeof noteUpdateSchema>;

const FOREIGN_FOLDER = "Choose a folder belonging to your account.";
const NOTE_NOT_FOUND = "Note not found.";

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
	return {
		notes: page.map((note) => ({ ...note, title: untitled(note.title) })),
		nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
	};
}

/** The note with its body, folder and tags. Links are resolved separately (`getNoteReferences`). */
export async function getNote(userId: string, id: string) {
	const note = await prisma.note.findFirst({ where: { id, userId }, include: noteCoreInclude() });
	if (!note) throw notFound(NOTE_NOT_FOUND);
	return { ...serializeNote(note), referencesLoaded: false };
}

const BACKLINK_LIMIT = 100;

/** Outgoing [[wikilinks]] (resolved against current titles) and up to 100 backlinks from active notes. */
export async function getNoteReferences(userId: string, id: string) {
	const note = await prisma.note.findFirst({
		where: { id, userId },
		select: {
			contentMarkdown: true,
			incomingLinks: {
				where: { sourceNote: { userId, archivedAt: null } },
				take: BACKLINK_LIMIT,
				orderBy: { id: "asc" },
				select: { sourceNote: { select: { id: true, title: true, updatedAt: true } } },
			},
		},
	});
	if (!note) throw notFound(NOTE_NOT_FOUND);
	const { wikilinks } = await resolveLiveWikilinks(userId, { contentMarkdown: note.contentMarkdown, wikilinks: [] });
	return {
		wikilinks,
		backlinks: note.incomingLinks.map((link) => link.sourceNote),
		backlinksLimited: note.incomingLinks.length === BACKLINK_LIMIT,
	};
}

async function findOwnedNote(userId: string, id: string) {
	const note = await prisma.note.findFirst({ where: { id, userId }, include: noteCoreInclude() });
	return note ? serializeNote(note) : null;
}

/**
 * Creates a note. A caller-chosen UUID `id` makes creation idempotent: retrying returns the existing
 * note with `created: false` instead of a duplicate.
 */
export async function createNote(userId: string, input: NoteCreateInput) {
	if (input.id) {
		const existing = await findOwnedNote(userId, input.id);
		if (existing) return { note: existing, created: false };
	}
	await enforceAccountQuota(prisma, userId, "note");
	const createData: Prisma.NoteCreateInput = {
		...(input.id ? { id: input.id } : {}),
		user: { connect: { id: userId } },
		...(input.folderId ? { folder: { connect: { id: input.folderId, userId } } } : {}),
		title: input.title,
		contentMarkdown: input.contentMarkdown,
		preview: makePreview(input.contentMarkdown),
	};
	try {
		if (!input.contentMarkdown && !input.tags.length) {
			// A blank note has no tags, links or backlinks, so only the folder needs to be read back.
			const created = await prisma.note.create({
				data: createData,
				include: { folder: { select: { id: true, name: true } } },
			});
			return { note: { ...created, tags: [], wikilinks: [], backlinks: [] }, created: true };
		}
		const include = noteDetailInclude(userId);
		const note = await prisma.$transaction(async (transaction) => {
			const created = await transaction.note.create({ data: createData, select: { id: true } });
			if (input.contentMarkdown) await refreshNoteLinks(transaction, userId, created.id, input.contentMarkdown);
			if (input.tags.length) await replaceNoteTags(transaction, created.id, userId, input.tags);
			return transaction.note.findFirstOrThrow({ where: { id: created.id, userId }, include });
		});
		return { note: await resolveLiveWikilinks(userId, serializeNote(note)), created: true };
	} catch (error) {
		if (input.id && error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
			// A concurrent retry with the same id won the race; return its note if it is ours.
			const existing = await findOwnedNote(userId, input.id);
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
	archivedAt?: Date | null;
	tags?: Array<{ id: string; name: string }>;
	wikilinks?: Array<{ rawTargetTitle: string; targetNoteId: string | null; targetTitle: string | null }>;
}

/**
 * Partially updates a note: rename, edit body, move (`folderId`, null = unfiled), replace tags, pin, or
 * archive/unarchive. Returns the id, new timestamp and only the derived data that changed.
 */
export async function updateNote(userId: string, id: string, input: NoteUpdateInput): Promise<NoteUpdateResult> {
	const updateData: Prisma.NoteUpdateInput = {
		...(input.title !== undefined ? { title: input.title } : {}),
		...(input.contentMarkdown !== undefined
			? { contentMarkdown: input.contentMarkdown, preview: makePreview(input.contentMarkdown) }
			: {}),
		...(input.folderId !== undefined
			? { folder: input.folderId ? { connect: { id: input.folderId, userId } } : { disconnect: true } }
			: {}),
		...(input.isPinned !== undefined ? { isPinned: input.isPinned } : {}),
		...(input.archived !== undefined ? { archivedAt: input.archived ? new Date() : null } : {}),
	};
	const select = { id: true, updatedAt: true, archivedAt: true } satisfies Prisma.NoteSelect;
	const withArchive = (note: { id: string; updatedAt: Date; archivedAt: Date | null }): NoteUpdateResult => ({
		id: note.id,
		updatedAt: note.updatedAt,
		...(input.archived !== undefined ? { archivedAt: note.archivedAt } : {}),
	});
	let linksChanged = false;

	try {
		// Moves, pins and archives touch one row, so they skip the transaction and the pre-read.
		if (input.contentMarkdown === undefined && input.tags === undefined) {
			return withArchive(await prisma.note.update({ where: { id, userId }, data: updateData, select }));
		}

		const note = await prisma.$transaction(async (transaction) => {
			const existing = await transaction.note.findFirst({
				where: { id, userId },
				select: { contentMarkdown: true },
			});
			if (!existing) return null;
			if (input.tags !== undefined) {
				const currentTags = await transaction.noteTag.findMany({
					where: { noteId: id },
					select: { tag: { select: { normalizedName: true } } },
				});
				const previous = currentTags.map(({ tag }) => tag.normalizedName).sort();
				const next = normalizeTagNames(input.tags).map(normalizeTagName).sort();
				if (JSON.stringify(previous) !== JSON.stringify(next))
					await replaceNoteTags(transaction, id, userId, input.tags);
			}
			if (input.contentMarkdown !== undefined) {
				const previous = parseWikilinkTargets(existing.contentMarkdown).sort();
				const next = parseWikilinkTargets(input.contentMarkdown).sort();
				linksChanged = JSON.stringify(previous) !== JSON.stringify(next);
				if (linksChanged) await refreshNoteLinks(transaction, userId, id, input.contentMarkdown);
			}
			const updated = await transaction.note.update({ where: { id, userId }, data: updateData, select });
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
				await resolveLiveWikilinks(userId, { contentMarkdown: input.contentMarkdown, wikilinks: [] })
			).wikilinks;
		}
		return result;
	} catch (error) {
		if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
			// The update matched nothing: either the note or the target folder is not the user's.
			const owned = await prisma.note.count({ where: { id, userId } });
			throw owned ? badRequest(FOREIGN_FOLDER) : notFound(NOTE_NOT_FOUND);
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
