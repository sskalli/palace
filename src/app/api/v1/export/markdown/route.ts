import { apiRoute, parseQuery } from "@/lib/api/handler";
import { downloadHeaders, exportMarkdown } from "@/lib/services/export";
import { exportQuerySchema } from "@/lib/validation";

/** Bulk download of the workspace: browser sessions only (token clients page through the JSON API). */
export const GET = apiRoute({ scope: "read", sessionOnly: true }, async ({ request, principal }) => {
	const result = await exportMarkdown(principal.userId, parseQuery(request, exportQuerySchema));
	return new Response(result.body as BodyInit, { headers: downloadHeaders(result.filename, result.contentType) });
});
