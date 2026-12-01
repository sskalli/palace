import type { z } from "zod";
import { authorize, type AccessRule } from "@/lib/api/auth";
import { ApiError, badRequest, errorResponse, toApiError, zodDetails } from "@/lib/api/errors";
import type { Principal } from "@/lib/api/principal";
import { recordIdSchema } from "@/lib/validation";

/** Default bound for JSON request bodies (a 100k-character note is at most ~400 KB of UTF-8). */
export const MAX_JSON_BODY_BYTES = 1_000_000;

interface HandlerInput<P> {
	request: Request;
	principal: Principal;
	params: P;
}

/**
 * Wraps a route handler: authenticates and authorizes the caller (one shared gate, see `authorize`),
 * runs the handler, and turns any thrown error into the standard JSON error response. Handlers stay
 * thin: parse input, call a service from `src/lib/services`, return `json(...)`.
 */
export function apiRoute<P = Record<string, never>>(
	rule: AccessRule,
	handler: (input: HandlerInput<P>) => Promise<Response>,
) {
	return async (request: Request, context?: { params: Promise<P> }): Promise<Response> => {
		try {
			const principal = await authorize(request, rule);
			const params = ((await context?.params) ?? {}) as P;
			return await handler({ request, principal, params });
		} catch (error) {
			return errorResponse(toApiError(error, `${request.method} ${new URL(request.url).pathname}`));
		}
	};
}

/** Private, per-user data: never cacheable by browsers or proxies. */
export function json(data: unknown, status = 200): Response {
	return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export function parseId(value: string | undefined, label = "ID"): string {
	const parsed = recordIdSchema.safeParse(value);
	if (!parsed.success) throw badRequest(`Invalid ${label}.`);
	return parsed.data;
}

export function parseQuery<S extends z.ZodTypeAny>(request: Request, schema: S): z.output<S> {
	const params = new URL(request.url).searchParams;
	const result = schema.safeParse(Object.fromEntries(params));
	if (!result.success) throw badRequest("Invalid query parameters.", zodDetails(result.error));
	return result.data;
}

/** Reads the body as bytes, enforcing `maxBytes` even when Content-Length is absent or wrong. */
export async function readBodyBytes(request: Request, maxBytes: number): Promise<Uint8Array> {
	const tooLarge = () => new ApiError(413, "payload_too_large", `The request body exceeds ${maxBytes} bytes.`);
	if (Number(request.headers.get("content-length")) > maxBytes) throw tooLarge();
	const reader = request.body?.getReader();
	if (!reader) return new Uint8Array();
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > maxBytes) {
				await reader.cancel();
				throw tooLarge();
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
}

/** Parses a JSON body: requires `Content-Type: application/json`, bounds size, validates with zod. */
export async function readJson<S extends z.ZodTypeAny>(
	request: Request,
	schema: S,
	maxBytes = MAX_JSON_BODY_BYTES,
): Promise<z.output<S>> {
	const type = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
	if (type !== "application/json") {
		throw new ApiError(415, "unsupported_media_type", "Send the request body as application/json.");
	}
	const bytes = await readBodyBytes(request, maxBytes);
	let payload: unknown;
	try {
		payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
	} catch {
		throw badRequest("The request body must be valid UTF-8 JSON.");
	}
	const result = schema.safeParse(payload);
	if (!result.success) throw badRequest("The request body is invalid.", zodDetails(result.error));
	return result.data;
}
