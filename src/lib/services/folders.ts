import { Prisma } from "@prisma/client";
import type { z } from "zod";
import { prisma } from "@/lib/prisma";
import { enforceAccountQuota } from "@/lib/abuse-controls";
import { badRequest, conflict, notFound } from "@/lib/api/errors";
import { ensureNameFree, FOLDER_NAME_CONFLICT, folderWithDescendantIds } from "@/lib/folders";
import { sharedItemIds } from "@/lib/sharing";
import type { folderCreateSchema, folderUpdateSchema } from "@/lib/validation";

/** Folder operations shared by the REST API and MCP tools. Every query is scoped by `userId`. */

export type FolderCreateInput = z.output<typeof folderCreateSchema>;
export type FolderUpdateInput = z.output<typeof folderUpdateSchema>;

const FOREIGN_PARENT = "Choose a parent folder belonging to your account.";
const folderSelect = { id: true, name: true, parentId: true } as const;

/**
 * One page of the user's folders (flat; rebuild the tree from `parentId`), ordered by name. `isShared` marks
 * folders the user has shared directly with someone.
 */
export async function listFolders(userId: string, query: { cursor?: string; limit: number }) {
	if (query.cursor && !(await prisma.folder.count({ where: { id: query.cursor, userId } }))) {
		throw badRequest("Invalid cursor for the folder list.");
	}
	const rows = await prisma.folder.findMany({
		where: { userId },
		...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
		orderBy: [{ name: "asc" }, { id: "asc" }],
		take: query.limit + 1,
		select: { ...folderSelect, _count: { select: { notes: { where: { archivedAt: null } } } } },
	});
	const page = rows.slice(0, query.limit);
	const shared = await sharedItemIds(userId, { folderIds: page.map((folder) => folder.id) });
	return {
		folders: page.map((folder) => ({ ...folder, isShared: shared.has(folder.id) })),
		nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
	};
}

async function findOwnedFolder(userId: string, id: string) {
	return prisma.folder.findFirst({ where: { id, userId }, select: folderSelect });
}

/** Creates a folder (optionally inside `parentId`). A caller-chosen UUID `id` makes retries idempotent. */
export async function createFolder(userId: string, input: FolderCreateInput) {
	const parentId = input.parentId ?? null;
	if (input.id) {
		const existing = await findOwnedFolder(userId, input.id);
		if (existing) return { folder: existing, created: false };
	}
	await enforceAccountQuota(prisma, userId, "folder");
	try {
		const folder = await prisma.$transaction(async (transaction) => {
			if (parentId) {
				const parent = await transaction.folder.findFirst({
					where: { id: parentId, userId },
					select: { id: true },
				});
				if (!parent) throw badRequest(FOREIGN_PARENT);
			}
			await ensureNameFree(transaction, userId, parentId, input.name);
			return transaction.folder.create({
				data: { ...(input.id ? { id: input.id } : {}), userId, name: input.name, parentId },
				select: folderSelect,
			});
		});
		return { folder, created: true };
	} catch (error) {
		if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
			if (input.id) {
				const existing = await findOwnedFolder(userId, input.id);
				if (existing) return { folder: existing, created: false };
			}
			throw conflict(FOLDER_NAME_CONFLICT);
		}
		throw error;
	}
}

/** Renames and/or moves a folder (`parentId: null` moves it to the root). Cycles are rejected. */
export async function updateFolder(userId: string, id: string, input: FolderUpdateInput) {
	try {
		const folder = await prisma.$transaction(async (transaction) => {
			const existing = await transaction.folder.findFirst({
				where: { id, userId },
				select: { name: true, parentId: true },
			});
			if (!existing) return null;
			const name = input.name ?? existing.name;
			const parentId = input.parentId === undefined ? existing.parentId : input.parentId;
			if (parentId && parentId !== existing.parentId) {
				const [parent, subtree] = await Promise.all([
					transaction.folder.findFirst({ where: { id: parentId, userId }, select: { id: true } }),
					folderWithDescendantIds(transaction, userId, id),
				]);
				if (!parent) throw badRequest(FOREIGN_PARENT);
				if (subtree.includes(parentId)) {
					throw badRequest("A folder cannot be moved into itself or one of its subfolders.");
				}
			}
			if (name !== existing.name || parentId !== existing.parentId) {
				await ensureNameFree(transaction, userId, parentId, name, id);
				await transaction.folder.updateMany({ where: { id, userId }, data: { name, parentId } });
			}
			return { id, name, parentId };
		});
		if (!folder) throw notFound("Folder not found.");
		return folder;
	} catch (error) {
		if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
			throw conflict(FOLDER_NAME_CONFLICT);
		}
		throw error;
	}
}

/**
 * Deletes a folder and its subfolders; their notes are kept and become unfiled. This is a hard delete
 * of folders, so it is exposed to browser sessions only, never to API tokens.
 */
export async function deleteFolder(userId: string, id: string) {
	const deleted = await prisma.$transaction(async (transaction) => {
		const ids = await folderWithDescendantIds(transaction, userId, id);
		if (!ids.length) return false;
		await transaction.note.updateMany({ where: { userId, folderId: { in: ids } }, data: { folderId: null } });
		await transaction.folder.deleteMany({ where: { userId, id: { in: ids } } });
		return true;
	});
	if (!deleted) throw notFound("Folder not found.");
	return { deleted: true as const, notesUnfiled: true as const };
}
