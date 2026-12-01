import { apiRoute, json, parseId } from "@/lib/api/handler";
import { getNoteReferences } from "@/lib/services/notes";

export const GET = apiRoute<{ id: string }>({ scope: "read" }, async ({ principal, params }) =>
	json(await getNoteReferences(principal.userId, parseId(params.id, "note ID"))),
);
