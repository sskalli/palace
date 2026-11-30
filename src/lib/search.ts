import type { Prisma } from "@prisma/client";

export function getSearchPreview(content: string, query: string): string {
	const plainText = content
		.replace(/[#>*_`~[\]()!|-]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	const index = plainText.toLowerCase().indexOf(query.toLowerCase());
	if (index < 0) return plainText.slice(0, 150);

	const start = Math.max(0, index - 55);
	const end = Math.min(plainText.length, index + query.length + 90);
	return `${start > 0 ? "…" : ""}${plainText.slice(start, end)}${end < plainText.length ? "…" : ""}`;
}

export function noteSearchWhere(userId: string, query: string): Prisma.NoteWhereInput {
	return {
		userId,
		archivedAt: null,
		OR: [
			{ title: { contains: query, mode: "insensitive" } },
			{ contentMarkdown: { contains: query, mode: "insensitive" } },
		],
	};
}
