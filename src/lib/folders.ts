import type { Prisma } from "@prisma/client";
import { conflict } from "@/lib/api/errors";

export const FOLDER_NAME_CONFLICT = "A folder with this name already exists here.";

/** Throws unless a sibling folder with this name does not already exist under `parentId`. */
export async function ensureNameFree(
	transaction: Prisma.TransactionClient,
	userId: string,
	parentId: string | null,
	name: string,
	excludeId?: string,
): Promise<void> {
	const clash = await transaction.folder.findFirst({
		where: { userId, parentId, name, ...(excludeId ? { id: { not: excludeId } } : {}) },
		select: { id: true },
	});
	if (clash) throw conflict(FOLDER_NAME_CONFLICT);
}

/** The user's folder `id` and every folder below it (empty when the folder is not theirs), via one recursive query. */
export async function folderWithDescendantIds(
	transaction: Prisma.TransactionClient,
	userId: string,
	id: string,
): Promise<string[]> {
	const rows = await transaction.$queryRaw<Array<{ id: string }>>`
		WITH RECURSIVE tree AS (
			SELECT "id" FROM "Folder" WHERE "id" = ${id} AND "userId" = ${userId}
			UNION
			SELECT f."id" FROM "Folder" f JOIN tree ON f."parentId" = tree."id" WHERE f."userId" = ${userId}
		)
		SELECT "id" FROM tree`;
	return rows.map((row) => row.id);
}
