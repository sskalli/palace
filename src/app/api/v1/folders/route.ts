import { apiRoute, json, parseQuery, readJson } from "@/lib/api/handler";
import { createFolder, listFolders } from "@/lib/services/folders";
import { folderCreateSchema, folderListQuerySchema } from "@/lib/validation";

export const GET = apiRoute({ scope: "read" }, async ({ request, principal }) =>
	json(await listFolders(principal.userId, parseQuery(request, folderListQuerySchema))),
);

export const POST = apiRoute({ scope: "write" }, async ({ request, principal }) => {
	const { folder, created } = await createFolder(principal.userId, await readJson(request, folderCreateSchema));
	return json(folder, created ? 201 : 200);
});
