import { apiRoute, json, parseId, readJson } from "@/lib/api/handler";
import { getNote, updateNote } from "@/lib/services/notes";
import { allowsSharedAccess } from "@/lib/sharing";
import { noteUpdateSchema } from "@/lib/validation";

type Params = { id: string };

/** Notes shared with the caller are readable and (with `edit`) editable from browser sessions only. */
export const GET = apiRoute<Params>({ scope: "read" }, async ({ principal, params }) =>
	json(
		await getNote(principal.userId, parseId(params.id, "note ID"), { allowShared: allowsSharedAccess(principal) }),
	),
);

export const PATCH = apiRoute<Params>({ scope: "write" }, async ({ request, principal, params }) => {
	const id = parseId(params.id, "note ID");
	const input = await readJson(request, noteUpdateSchema);
	return json(await updateNote(principal.userId, id, input, { allowShared: allowsSharedAccess(principal) }));
});
