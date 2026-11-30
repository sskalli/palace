import { apiRoute, json, parseId, readJson } from "@/lib/api/handler";
import { getNote, updateNote } from "@/lib/services/notes";
import { noteUpdateSchema } from "@/lib/validation";

type Params = { id: string };

export const GET = apiRoute<Params>({ scope: "read" }, async ({ principal, params }) =>
	json(await getNote(principal.userId, parseId(params.id, "note ID"))),
);

export const PATCH = apiRoute<Params>({ scope: "write" }, async ({ request, principal, params }) => {
	const id = parseId(params.id, "note ID");
	return json(await updateNote(principal.userId, id, await readJson(request, noteUpdateSchema)));
});
