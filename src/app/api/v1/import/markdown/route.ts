import { ApiError, badRequest } from "@/lib/api/errors";
import { apiRoute, json, readBodyBytes } from "@/lib/api/handler";
import { importMarkdown } from "@/lib/import-markdown-server";
import { IMPORT_LIMITS, validateMarkdownImport } from "@/lib/markdown-import";

/** Bulk Markdown import from the web app's drag and drop: browser sessions only. */
export const POST = apiRoute({ scope: "write", sessionOnly: true }, async ({ request, principal }) => {
	if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
		throw new ApiError(415, "unsupported_media_type", "Send a JSON import.");
	}
	let bytes: Uint8Array;
	try {
		bytes = await readBodyBytes(request, IMPORT_LIMITS.requestBytes);
	} catch (error) {
		if (error instanceof ApiError && error.status === 413) {
			throw new ApiError(
				413,
				"payload_too_large",
				"The import is too large. Import at most 2 MB of Markdown at a time.",
			);
		}
		throw error;
	}
	let payload: unknown;
	try {
		payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
	} catch {
		throw badRequest("The import must contain valid JSON and UTF-8 text.");
	}
	const input = validateMarkdownImport(payload);
	const result = await importMarkdown(principal.userId, input);
	return json({ ...result, skipped: input.skipped }, 201);
});
