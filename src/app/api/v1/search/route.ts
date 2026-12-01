import { apiRoute, json, parseQuery } from "@/lib/api/handler";
import { searchNotes } from "@/lib/services/search";
import { searchQuerySchema } from "@/lib/validation";

export const GET = apiRoute({ scope: "read" }, async ({ request, principal }) =>
	json(await searchNotes(principal.userId, parseQuery(request, searchQuerySchema))),
);
