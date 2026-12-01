import { apiRoute, json, parseQuery, readJson } from "@/lib/api/handler";
import { createNote, listNotes } from "@/lib/services/notes";
import { noteCreateSchema, noteListQuerySchema } from "@/lib/validation";

export const GET = apiRoute({ scope: "read" }, async ({ request, principal }) =>
	json(await listNotes(principal.userId, parseQuery(request, noteListQuerySchema))),
);

export const POST = apiRoute({ scope: "write" }, async ({ request, principal }) => {
	const { note, created } = await createNote(principal.userId, await readJson(request, noteCreateSchema));
	return json(note, created ? 201 : 200);
});
