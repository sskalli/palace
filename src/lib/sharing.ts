import { Prisma } from "@prisma/client";
import type { Principal } from "@/lib/api/principal";
import { prisma } from "@/lib/prisma";
import type { SharePermissionName } from "@/lib/validation";

/**
 * Effective access to notes and folders shared between accounts (see docs/sharing.md).
 *
 * A recipient's permission on an item is the strongest of every share covering it: a direct share of the note,
 * or a share of any ancestor folder (folder shares are live and recursive). Archived notes are never accessible
 * to recipients. Shared access exists only for browser sessions: personal access tokens and MCP stay strictly
 * owner-scoped, so services only consult shares when the caller passes `allowShared: true`.
 */

export type AccessRole = "owner" | SharePermissionName;

export interface SharedAccessOption {
	/** Consider items shared with the caller. Only true for browser-session principals (`allowsSharedAccess`). */
	allowShared?: boolean;
}

export interface ItemAccess {
	role: AccessRole;
	ownerId: string;
}

export interface NoteAccess extends ItemAccess {
	/** Whether the caller may see the note's folder (owner, or the folder lies inside a folder shared with them). */
	folderVisible: boolean;
}

/** Shared access is a web-app feature: delegated credentials (tokens, MCP, future OAuth) never get it. */
export function allowsSharedAccess(principal: Principal): boolean {
	return principal.method === "session";
}

/** Public profile of a note or folder owner, as shown to recipients. */
export const ownerSelect = { id: true, email: true, name: true } satisfies Prisma.UserSelect;

/** Database enum (`VIEW` / `EDIT`) to wire format (`view` / `edit`); accepts either spelling. */
export function permissionName(permission: string): SharePermissionName {
	return permission.toUpperCase() === "EDIT" ? "edit" : "view";
}

export function permissionValue(permission: SharePermissionName): "VIEW" | "EDIT" {
	return permission === "edit" ? "EDIT" : "VIEW";
}

/** `edit` beats `view` (either spelling); null when there is no share at all. */
export function strongestPermission(permissions: Iterable<string>): SharePermissionName | null {
	let strongest: SharePermissionName | null = null;
	for (const permission of permissions) {
		if (permissionName(permission) === "edit") return "edit";
		strongest = "view";
	}
	return strongest;
}

/**
 * Shares held by `recipientId` that cover a note (directly, or through its folder's ancestors) or a folder
 * (itself or its ancestors). One recursive query walks up the owner's folder tree.
 */
async function coveringShares(
	recipientId: string,
	ownerId: string,
	target: { noteId: string | null; folderId: string | null },
): Promise<Array<{ permission: string; folderId: string | null }>> {
	return prisma.$queryRaw<Array<{ permission: string; folderId: string | null }>>`
		WITH RECURSIVE ancestors AS (
			SELECT f."id", f."parentId" FROM "Folder" f WHERE f."id" = ${target.folderId} AND f."userId" = ${ownerId}
			UNION
			SELECT f."id", f."parentId" FROM "Folder" f JOIN ancestors a ON f."id" = a."parentId" WHERE f."userId" = ${ownerId}
		)
		SELECT s."permission"::text AS "permission", s."folderId"
		FROM "Share" s
		WHERE s."recipientId" = ${recipientId} AND s."ownerId" = ${ownerId}
			AND (s."noteId" = ${target.noteId} OR s."folderId" IN (SELECT "id" FROM ancestors))`;
}

/** Access to an already-loaded note. Owners never cost a query; recipients cost one. */
export async function noteAccessFor(
	userId: string,
	note: { id: string; userId: string; folderId: string | null; archivedAt: Date | null },
	{ allowShared = false }: SharedAccessOption = {},
): Promise<NoteAccess | null> {
	if (note.userId === userId) return { role: "owner", ownerId: userId, folderVisible: true };
	if (!allowShared || note.archivedAt) return null;
	const shares = await coveringShares(userId, note.userId, { noteId: note.id, folderId: note.folderId });
	const permission = strongestPermission(shares.map((share) => share.permission));
	if (!permission) return null;
	return {
		role: permission,
		ownerId: note.userId,
		folderVisible: shares.some((share) => share.folderId !== null),
	};
}

/** The caller's effective access to a note, or null (missing, foreign and unshared, or archived for a recipient). */
export async function resolveNoteAccess(
	userId: string,
	noteId: string,
	options: SharedAccessOption = {},
): Promise<NoteAccess | null> {
	const note = await prisma.note.findFirst({
		where: options.allowShared ? { id: noteId } : { id: noteId, userId },
		select: { id: true, userId: true, folderId: true, archivedAt: true },
	});
	return note ? noteAccessFor(userId, note, options) : null;
}

/** The caller's effective access to a folder, or null. */
export async function resolveFolderAccess(
	userId: string,
	folderId: string,
	{ allowShared = false }: SharedAccessOption = {},
): Promise<ItemAccess | null> {
	const folder = await prisma.folder.findFirst({
		where: allowShared ? { id: folderId } : { id: folderId, userId },
		select: { userId: true },
	});
	if (!folder) return null;
	if (folder.userId === userId) return { role: "owner", ownerId: userId };
	const shares = await coveringShares(userId, folder.userId, { noteId: null, folderId });
	const permission = strongestPermission(shares.map((share) => share.permission));
	return permission ? { role: permission, ownerId: folder.userId } : null;
}

/**
 * The subset of `noteIds` (all owned by `ownerId`) that `recipientId` can open: active notes shared directly or
 * lying in a shared folder's subtree. Used to hide wikilinks and backlinks to notes the recipient cannot see.
 */
export async function accessibleNoteIds(recipientId: string, ownerId: string, noteIds: string[]): Promise<Set<string>> {
	const ids = [...new Set(noteIds)];
	if (!ids.length) return new Set();
	const rows = await prisma.$queryRaw<Array<{ id: string }>>`
		WITH RECURSIVE shared_folders AS (
			SELECT f."id" FROM "Folder" f JOIN "Share" s ON s."folderId" = f."id"
			WHERE s."recipientId" = ${recipientId} AND s."ownerId" = ${ownerId} AND f."userId" = ${ownerId}
			UNION
			SELECT c."id" FROM "Folder" c JOIN shared_folders p ON c."parentId" = p."id" WHERE c."userId" = ${ownerId}
		)
		SELECT n."id" FROM "Note" n
		WHERE n."id" IN (${Prisma.join(ids)}) AND n."userId" = ${ownerId} AND n."archivedAt" IS NULL
			AND (
				n."folderId" IN (SELECT "id" FROM shared_folders)
				OR EXISTS (
					SELECT 1 FROM "Share" s
					WHERE s."noteId" = n."id" AND s."recipientId" = ${recipientId} AND s."ownerId" = ${ownerId}
				)
			)`;
	return new Set(rows.map((row) => row.id));
}

type Wikilink = { rawTargetTitle: string; targetNoteId: string | null; targetTitle: string | null };

/** Shows a recipient only the wikilinks and backlinks that point at notes they can open; others read as unresolved. */
export async function filterReferencesForRecipient<B extends { id: string }>(
	recipientId: string,
	ownerId: string,
	references: { wikilinks: Wikilink[]; backlinks: B[] },
): Promise<{ wikilinks: Wikilink[]; backlinks: B[] }> {
	const candidates = [
		...references.wikilinks.flatMap((link) => (link.targetNoteId ? [link.targetNoteId] : [])),
		...references.backlinks.map((link) => link.id),
	];
	const visible = await accessibleNoteIds(recipientId, ownerId, candidates);
	return {
		wikilinks: references.wikilinks.map((link) =>
			link.targetNoteId && visible.has(link.targetNoteId)
				? link
				: { rawTargetTitle: link.rawTargetTitle, targetNoteId: null, targetTitle: null },
		),
		backlinks: references.backlinks.filter((link) => visible.has(link.id)),
	};
}

/** Which of the owner's notes/folders they have shared directly with at least one person (`isShared`). */
export async function sharedItemIds(
	ownerId: string,
	items: { noteIds?: string[]; folderIds?: string[] },
): Promise<Set<string>> {
	const noteIds = items.noteIds ?? [];
	const folderIds = items.folderIds ?? [];
	if (!noteIds.length && !folderIds.length) return new Set();
	const rows = await prisma.share.findMany({
		where: {
			ownerId,
			OR: [
				...(noteIds.length ? [{ noteId: { in: noteIds } }] : []),
				...(folderIds.length ? [{ folderId: { in: folderIds } }] : []),
			],
		},
		select: { noteId: true, folderId: true },
	});
	return new Set(rows.flatMap((row) => [row.noteId, row.folderId].filter((id): id is string => id !== null)));
}
