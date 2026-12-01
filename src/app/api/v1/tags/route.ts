import { apiRoute, json, parseQuery } from "@/lib/api/handler";
import { listTags } from "@/lib/services/tags";
import { tagListQuerySchema } from "@/lib/validation";

export const GET = apiRoute({ scope: "read" }, async ({ request, principal }) =>
	json(await listTags(principal.userId, parseQuery(request, tagListQuerySchema))),
);
