import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { enforceShareLookupRateLimit } from "@/lib/abuse-controls";
import { badRequest, notFound } from "@/lib/api/errors";
import { ownerSelect, permissionName, permissionValue, strongestPermission } from "@/lib/sharing";
import type { ShareCreateInput, SharePermissionName } from "@/lib/validation";

/**
 * Share management (owner) and the "Shared with me" listing (recipient); see docs/sharing.md. These are exposed
 * to browser sessions only: personal access tokens and MCP never see or manage shares.
 */

type ShareTarget = { noteId?: string; folderId?: string };

/** Caps for `listSharedWithMe`. */
export const SHARED_LIMITS = { folders: 2000, notes: 5000 } as const;

const NO_SUCH_USER = "No Palace user with that email.";
const SHARE_NOT_FOUND = "Share not found.";

const shareSelect = {
	id: true,
	permission: true,
	createdAt: true,
	recipient: { select: ownerSelect },
} satisfies Prisma.ShareSelect;

type ShareRow = Prisma.ShareGetPayload<{ select: typeof shareSelect }>;

function serializeShare(share: ShareRow) {
	return {
		id: share.id,
		permission: permissionName(share.permission),
		createdAt: share.createdAt,
		recipient: share.recipient,
	};
}

/** 404 unless the caller owns the note or folder (a foreign item is indistinguishable from a missing one). */
async function assertOwnsTarget(userId: string, target: ShareTarget): Promise<void> {
	if (target.noteId) {
		const note = await prisma.note.findFirst({ where: { id: target.noteId, userId }, select: { id: true } });
		if (!note) throw notFound("Note not found.");
	} else if (target.folderId) {
		const folder = await prisma.folder.findFirst({ where: { id: target.folderId, userId }, select: { id: true } });
		if (!folder) throw notFound("Folder not found.");
	} else {
		throw badRequest("Choose exactly one of noteId or folderId.");
	}
}

const targetWhere = (target: ShareTarget) =>
	target.noteId ? { noteId: target.noteId } : { folderId: target.folderId };

/** Everyone the caller's note or folder is shared with, oldest first. */
export async function listShares(userId: string, target: ShareTarget) {
	await assertOwnsTarget(userId, target);
	const shares = await prisma.share.findMany({
		where: { ownerId: userId, ...targetWhere(target) },
		orderBy: [{ createdAt: "asc" }, { id: "asc" }],
		select: shareSelect,
	});
	return { shares: shares.map(serializeShare) };
}

/** Exact, case-insensitive email match. Registration stores emails lower-cased, so the unique index usually answers. */
async function findUserByEmail(email: string) {
	const normalized = email.trim().toLowerCase();
	return (
		(await prisma.user.findUnique({ where: { email: normalized }, select: { id: true } })) ??
		(await prisma.user.findFirst({
			where: { email: { equals: normalized, mode: "insensitive" } },
			select: { id: true },
		}))
	);
}

/**
 * Shares the caller's note or folder with the account registered under `email`. Sharing again with the same
 * person updates the permission (`created: false`). Rate limited per account, since it reveals whether an
 * address has an account.
 */
export async function createShare(userId: string, input: ShareCreateInput) {
	await enforceShareLookupRateLimit(userId);
	await assertOwnsTarget(userId, input);
	const recipient = await findUserByEmail(input.email);
	if (!recipient) throw notFound(NO_SUCH_USER);
	if (recipient.id === userId) throw badRequest("You cannot share with yourself.");

	const permission = permissionValue(input.permission);
	const unique: Prisma.ShareWhereUniqueInput = input.noteId
		? { noteId_recipientId: { noteId: input.noteId, recipientId: recipient.id } }
		: { folderId_recipientId: { folderId: input.folderId!, recipientId: recipient.id } };
	const update = () => prisma.share.update({ where: unique, data: { permission }, select: shareSelect });

	if (await prisma.share.findUnique({ where: unique, select: { id: true } })) {
		return { share: serializeShare(await update()), created: false };
	}
	try {
		const share = await prisma.share.create({
			data: { ownerId: userId, recipientId: recipient.id, ...targetWhere(input), permission },
			select: shareSelect,
		});
		return { share: serializeShare(share), created: true };
	} catch (error) {
		// A concurrent request created the same share first: apply this permission to it.
		if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
			return { share: serializeShare(await update()), created: false };
		}
		throw error;
	}
}

/** Changes the permission of a share the caller owns. */
export async function updateSharePermission(userId: string, shareId: string, permission: SharePermissionName) {
	const { count } = await prisma.share.updateMany({
		where: { id: shareId, ownerId: userId },
		data: { permission: permissionValue(permission) },
	});
	if (!count) throw notFound(SHARE_NOT_FOUND);
	const share = await prisma.share.findFirst({ where: { id: shareId, ownerId: userId }, select: shareSelect });
	if (!share) throw notFound(SHARE_NOT_FOUND);
	return { share: serializeShare(share) };
}

/** Deletes a share: the owner revokes it, or the recipient removes it from their "Shared" section. */
export async function deleteShare(userId: string, shareId: string) {
	const { count } = await prisma.share.deleteMany({
		where: { id: shareId, OR: [{ ownerId: userId }, { recipientId: userId }] },
	});
	if (!count) throw notFound(SHARE_NOT_FOUND);
	return { deleted: true as const };
}

/**
 * Everything shared with the caller: the shares themselves (`roots`), every folder in a shared folder's subtree,
 * and every active note in those folders or shared directly, each once with its effective permission.
 */
export async function listSharedWithMe(userId: string) {
	const shares = await prisma.share.findMany({
		where: { recipientId: userId },
		select: {
			id: true,
			noteId: true,
			folderId: true,
			permission: true,
			owner: { select: ownerSelect },
			note: { select: { title: true, archivedAt: true } },
			folder: { select: { name: true } },
		},
	});

	// Every folder below a shared folder (live), with the strongest permission of the shares covering it.
	const folderRows = await prisma.$queryRaw<
		Array<{ id: string; name: string; parentId: string | null; canEdit: boolean }>
	>`
		WITH RECURSIVE tree AS (
			SELECT f."id", f."name", f."parentId", f."userId", s."permission"::text AS "permission"
			FROM "Share" s JOIN "Folder" f ON f."id" = s."folderId" AND f."userId" = s."ownerId"
			WHERE s."recipientId" = ${userId}
			UNION
			SELECT c."id", c."name", c."parentId", c."userId", t."permission"
			FROM "Folder" c JOIN tree t ON c."parentId" = t."id" AND c."userId" = t."userId"
		)
		SELECT "id", "name", "parentId", bool_or("permission" = 'EDIT') AS "canEdit"
		FROM tree
		GROUP BY "id", "name", "parentId"
		ORDER BY "name" ASC, "id" ASC
		LIMIT ${SHARED_LIMITS.folders}`;
	const folderPermission = new Map<string, SharePermissionName>(
		folderRows.map((folder) => [folder.id, folder.canEdit ? "edit" : "view"]),
	);

	const folderIds = [...folderPermission.keys()];
	const inSharedFolder = folderIds.length
		? Prisma.sql`(n."folderId" IN (${Prisma.join(folderIds)}) AND f."userId" = n."userId")`
		: Prisma.sql`FALSE`;
	const noteRows = await prisma.$queryRaw<Array<{ id: string; title: string; folderId: string | null }>>`
		SELECT n."id", n."title", n."folderId"
		FROM "Note" n LEFT JOIN "Folder" f ON f."id" = n."folderId"
		WHERE n."archivedAt" IS NULL AND (
			${inSharedFolder}
			OR EXISTS (
				SELECT 1 FROM "Share" s
				WHERE s."noteId" = n."id" AND s."recipientId" = ${userId} AND s."ownerId" = n."userId"
			)
		)
		ORDER BY n."title" ASC, n."id" ASC
		LIMIT ${SHARED_LIMITS.notes}`;

	const directNotePermission = new Map<string, string>();
	for (const share of shares) if (share.noteId) directNotePermission.set(share.noteId, share.permission);
	const notes = noteRows.map((note) => {
		const covering = [
			directNotePermission.get(note.id),
			note.folderId ? folderPermission.get(note.folderId) : null,
		];
		const permission = strongestPermission(covering.filter((value): value is string => !!value)) ?? "view";
		return { id: note.id, title: note.title.trim() || "Untitled note", folderId: note.folderId, permission };
	});
	const notePermission = new Map(notes.map((note) => [note.id, note.permission]));

	const roots = shares
		// Archived notes are never visible to recipients.
		.filter((share) => share.folderId || (share.note && !share.note.archivedAt))
		.map((share) => {
			const id = (share.folderId ?? share.noteId)!;
			const effective = share.folderId ? folderPermission.get(id) : notePermission.get(id);
			return {
				shareId: share.id,
				kind: share.folderId ? ("folder" as const) : ("note" as const),
				id,
				permission: effective ?? permissionName(share.permission),
				owner: share.owner,
				sortKey: share.folder?.name ?? (share.note?.title.trim() || "Untitled note"),
			};
		})
		.sort((left, right) => left.sortKey.localeCompare(right.sortKey) || left.id.localeCompare(right.id))
		.map(({ sortKey: _sortKey, ...root }) => root);

	return {
		roots,
		folders: folderRows.map((folder) => ({
			id: folder.id,
			name: folder.name,
			parentId: folder.parentId,
			permission: folderPermission.get(folder.id)!,
		})),
		notes,
	};
}
