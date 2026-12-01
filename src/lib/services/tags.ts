import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { badRequest } from "@/lib/api/errors";

export interface TagSummary {
	id: string;
	name: string;
	normalizedName: string;
	noteCount: number;
}

/**
 * One page of the user's tags that are attached to at least one active note, ordered by normalized name.
 * Tags are created implicitly by setting a note's `tags`.
 */
export async function listTags(userId: string, query: { cursor?: string; limit: number }) {
	let after = Prisma.empty;
	if (query.cursor) {
		const cursor = await prisma.tag.findFirst({
			where: { id: query.cursor, userId },
			select: { id: true, normalizedName: true },
		});
		if (!cursor) throw badRequest("Invalid cursor for the tag list.");
		after = Prisma.sql`AND (t."normalizedName", t."id") > (${cursor.normalizedName}, ${cursor.id})`;
	}
	const rows = await prisma.$queryRaw<TagSummary[]>`
		SELECT t."id", t."name", t."normalizedName", COUNT(n."id")::int AS "noteCount"
		FROM "Tag" t
		JOIN "NoteTag" nt ON nt."tagId" = t."id"
		JOIN "Note" n ON n."id" = nt."noteId" AND n."archivedAt" IS NULL AND n."userId" = ${userId}
		WHERE t."userId" = ${userId} ${after}
		GROUP BY t."id", t."name", t."normalizedName"
		ORDER BY t."normalizedName", t."id"
		LIMIT ${query.limit + 1}`;
	const page = rows.slice(0, query.limit);
	return { tags: page, nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null };
}
