import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { authorize } from "@/lib/api/auth";
import { errorResponse, toApiError } from "@/lib/api/errors";
import { MAX_JSON_BODY_BYTES } from "@/lib/api/handler";
import { createMcpServer } from "@/lib/mcp/server";

/**
 * Remote MCP server (Streamable HTTP, stateless, JSON responses). Bearer tokens only: the session cookie
 * is never consulted, so a malicious page cannot drive tools with a signed-in user's browser.
 * Tool-level scope checks happen inside each tool; connecting requires the `read` scope.
 */
export async function POST(request: Request): Promise<Response> {
	let principal;
	try {
		principal = await authorize(request, { scope: "read", allowSession: false });
	} catch (error) {
		return errorResponse(toApiError(error, "MCP authentication"));
	}

	// Stateless mode: a fresh server and transport per request, no session ids, nothing kept in memory.
	const server = createMcpServer(principal);
	const transport = new WebStandardStreamableHTTPServerTransport({
		sessionIdGenerator: undefined,
		enableJsonResponse: true,
		maxRequestBodySize: MAX_JSON_BODY_BYTES,
	});
	try {
		await server.connect(transport);
		const response = await transport.handleRequest(request);
		response.headers.set("Cache-Control", "no-store");
		return response;
	} catch (error) {
		return errorResponse(toApiError(error, "MCP request"));
	} finally {
		await server.close().catch(() => undefined);
	}
}

/** No server-initiated SSE stream or sessions in stateless mode. */
function methodNotAllowed(): Response {
	return Response.json(
		{ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed. Use POST." }, id: null },
		{ status: 405, headers: { Allow: "POST", "Cache-Control": "no-store" } },
	);
}

export const GET = methodNotAllowed;
export const DELETE = methodNotAllowed;
