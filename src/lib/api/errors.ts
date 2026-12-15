import { Prisma } from "@prisma/client";
import { ZodError } from "zod";

/** Machine-readable error codes. Clients should branch on these, never on `message`. */
export type ApiErrorCode =
	| "invalid_request"
	| "unauthorized"
	| "forbidden"
	| "insufficient_scope"
	| "not_found"
	| "conflict"
	| "edit_conflict"
	| "payload_too_large"
	| "unsupported_media_type"
	| "quota_exceeded"
	| "rate_limited"
	| "service_unavailable"
	| "internal_error";

export interface ApiErrorDetail {
	path: string;
	message: string;
}

/**
 * An error that is safe to show to the caller. Services throw it; the REST wrapper turns it into
 * `{ "error": { "code", "message", "details"? } }` and MCP tools into an `isError` result.
 */
export class ApiError extends Error {
	constructor(
		readonly status: number,
		readonly code: ApiErrorCode,
		message: string,
		readonly details?: ApiErrorDetail[],
		readonly headers?: Record<string, string>,
	) {
		super(message);
		this.name = "ApiError";
	}
}

export const badRequest = (message: string, details?: ApiErrorDetail[]) =>
	new ApiError(400, "invalid_request", message, details);
export const notFound = (message: string) => new ApiError(404, "not_found", message);
export const conflict = (message: string) => new ApiError(409, "conflict", message);
export const forbidden = (message: string) => new ApiError(403, "forbidden", message);
/** The note changed since the caller's `expectedVersion`; nothing was written. */
export const editConflict = () =>
	new ApiError(409, "edit_conflict", "This note was changed elsewhere. Reload it before saving again.");

const codeByStatus: Record<number, ApiErrorCode> = {
	400: "invalid_request",
	401: "unauthorized",
	403: "forbidden",
	404: "not_found",
	409: "conflict",
	413: "payload_too_large",
	415: "unsupported_media_type",
	429: "rate_limited",
};

/** Wraps a legacy `(message, status)` error (e.g. MarkdownImportError) in an ApiError. */
export function fromStatus(status: number, message: string): ApiError {
	const code = codeByStatus[status];
	return code ? new ApiError(status, code, message) : new ApiError(500, "internal_error", message);
}

export function zodDetails(error: ZodError): ApiErrorDetail[] {
	return error.issues.slice(0, 20).map((issue) => ({ path: issue.path.join("."), message: issue.message }));
}

/** Normalizes anything thrown by a handler or service. Unknown errors are logged and hidden. */
export function toApiError(error: unknown, context = "API request"): ApiError {
	if (error instanceof ApiError) return error;
	if (error instanceof ZodError) return badRequest("The request is invalid.", zodDetails(error));
	if (error instanceof Error && "status" in error && typeof error.status === "number" && codeByStatus[error.status]) {
		return fromStatus(error.status, error.message);
	}
	const KnownRequestError = Prisma.PrismaClientKnownRequestError as unknown;
	if (typeof KnownRequestError === "function" && error instanceof Prisma.PrismaClientKnownRequestError) {
		if (error.code === "P2002") return conflict("A conflicting record already exists.");
		if (error.code === "P2025") return notFound("The record was not found.");
	}
	console.error(`${context} failed`, error);
	return new ApiError(500, "internal_error", "The request could not be completed.");
}

export function errorBody(error: ApiError) {
	return {
		error: {
			code: error.code,
			message: error.message,
			...(error.details?.length ? { details: error.details } : {}),
		},
	};
}

export function errorResponse(error: ApiError): Response {
	return Response.json(errorBody(error), {
		status: error.status,
		headers: { "Cache-Control": "no-store", ...error.headers },
	});
}
