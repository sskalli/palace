import { apiRoute, json, parseQuery } from "@/lib/api/handler";
import { listNoteTree } from "@/lib/services/notes";
import { noteTreeQuerySchema } from "@/lib/validation";

export const GET = apiRoute({ scope: "read" }, async ({ request, principal }) =>
	json(await listNoteTree(principal.userId, parseQuery(request, noteTreeQuerySchema))),
);
