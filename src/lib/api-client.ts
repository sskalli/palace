/** Extracts the message from the API error format `{ "error": { "code", "message" } }`. */
export function apiErrorMessage(payload: unknown): string | null {
	if (typeof payload !== "object" || payload === null || !("error" in payload)) return null;
	const error = payload.error;
	if (typeof error === "string") return error;
	if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string")
		return error.message;
	return null;
}

/** The machine-readable code from the API error format, if any. */
export function apiErrorCode(payload: unknown): string | null {
	if (typeof payload !== "object" || payload === null || !("error" in payload)) return null;
	const error = payload.error;
	if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string")
		return error.code;
	return null;
}

/** A failed API call; `message` is the server message (or the caller's fallback). */
export class ApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly code: string | null,
	) {
		super(message);
		this.name = "ApiError";
	}
}

/** True when a save was rejected because the note changed since it was loaded (`409 edit_conflict`). */
export function isEditConflict(cause: unknown): boolean {
	return (
		typeof cause === "object" &&
		cause !== null &&
		"code" in cause &&
		(cause as { code: unknown }).code === "edit_conflict"
	);
}

/** Calls the app's JSON API. Throws an Error carrying the server message (or `fallback`) on failure. */
export async function api<T = unknown>(
	url: string,
	options: { method?: string; body?: unknown; fallback?: string } = {},
): Promise<T> {
	const { method = "GET", body, fallback = "The request could not be completed." } = options;
	const response = await fetch(url, {
		method,
		headers: body === undefined ? undefined : { "Content-Type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const payload: unknown = await response.json().catch(() => null);
	if (!response.ok) throw new ApiError(apiErrorMessage(payload) ?? fallback, response.status, apiErrorCode(payload));
	return payload as T;
}

/** Follows `nextCursor` through every page of a list endpoint and concatenates `key` from each page. */
export async function apiAll<T, K extends string>(url: string, key: K, maxPages = 20): Promise<T[]> {
	const items: T[] = [];
	let cursor: string | null = null;
	for (let page = 0; page < maxPages; page++) {
		const separator = url.includes("?") ? "&" : "?";
		const next: Record<K, T[]> & { nextCursor: string | null } = await api(
			cursor ? `${url}${separator}cursor=${encodeURIComponent(cursor)}` : url,
		);
		items.push(...next[key]);
		cursor = next.nextCursor;
		if (!cursor) break;
	}
	return items;
}

export function errorText(cause: unknown, fallback: string): string {
	return cause instanceof Error ? cause.message : fallback;
}

/** Tells the sidebar to reload folders and tags. */
export function notifyNavigationChanged(): void {
	window.dispatchEvent(new CustomEvent("palace:navigation-changed"));
}

/** Tells the sidebar to reload the "Shared" section. */
export function notifySharedChanged(): void {
	window.dispatchEvent(new CustomEvent("palace:shared-changed"));
}

/** Asks the app shell to create a note. */
export function requestNewNote(): void {
	window.dispatchEvent(new CustomEvent("palace:new-note"));
}

/** Show a note from the workspace cache immediately while its URL transition finishes. */
export function requestOpenNote(noteId: string): void {
	window.dispatchEvent(new CustomEvent("palace:open-note", { detail: noteId }));
}
