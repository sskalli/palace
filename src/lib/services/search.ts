import { prisma } from "@/lib/prisma";
import { badRequest } from "@/lib/api/errors";
import { getSearchPreview, noteSearchWhere } from "@/lib/search";
import type { SearchQuery } from "@/lib/validation";

/**
 * Case-insensitive substring search over titles and bodies of the user's active (non-archived) notes,
 * most recently updated first. Returns a snippet around the first match.
 */
export async function searchNotes(userId: string, query: SearchQuery) {
	const q = query.q.trim();
	if (!q) return { results: [], nextCursor: null };
	const where = noteSearchWhere(userId, q);
	if (query.cursor && !(await prisma.note.count({ where: { ...where, id: query.cursor } }))) {
		throw badRequest("Invalid cursor for this search.");
	}
	const rows = await prisma.note.findMany({
		where,
		...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
		orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
		take: query.limit + 1,
		select: {
			id: true,
			title: true,
			contentMarkdown: true,
			updatedAt: true,
			folder: { select: { id: true, name: true } },
			noteTags: { select: { tag: { select: { id: true, name: true } } } },
		},
	});
	const page = rows.slice(0, query.limit);
	return {
		results: page.map((note) => ({
			id: note.id,
			title: note.title.trim() || "Untitled note",
			preview: getSearchPreview(note.contentMarkdown, q),
			folder: note.folder,
			tags: note.noteTags.map(({ tag }) => tag),
			updatedAt: note.updatedAt,
		})),
		nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
	};
}
