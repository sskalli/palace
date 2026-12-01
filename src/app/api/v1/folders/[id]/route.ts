import { apiRoute, json, parseId, readJson } from "@/lib/api/handler";
import { deleteFolder, updateFolder } from "@/lib/services/folders";
import { folderUpdateSchema } from "@/lib/validation";

type Params = { id: string };

export const PATCH = apiRoute<Params>({ scope: "write" }, async ({ request, principal, params }) => {
	const id = parseId(params.id, "folder ID");
	return json(await updateFolder(principal.userId, id, await readJson(request, folderUpdateSchema)));
});

/** Hard-deletes folders (notes are kept, unfiled): browser sessions only. */
export const DELETE = apiRoute<Params>({ scope: "write", sessionOnly: true }, async ({ principal, params }) =>
	json(await deleteFolder(principal.userId, parseId(params.id, "folder ID"))),
);
