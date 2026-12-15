import { apiRoute, json, parseQuery, readJson } from "@/lib/api/handler";
import { createNote, listNotes } from "@/lib/services/notes";
import { allowsSharedAccess } from "@/lib/sharing";
import { noteCreateSchema, noteListQuerySchema } from "@/lib/validation";

export const GET = apiRoute({ scope: "read" }, async ({ request, principal }) =>
	json(await listNotes(principal.userId, parseQuery(request, noteListQuerySchema))),
);

/** A browser session may create a note in a folder shared with it (`edit`); the folder owner owns the note. */
export const POST = apiRoute({ scope: "write" }, async ({ request, principal }) => {
	const input = await readJson(request, noteCreateSchema);
	const { note, created } = await createNote(principal.userId, input, { allowShared: allowsSharedAccess(principal) });
	return json(note, created ? 201 : 200);
});
