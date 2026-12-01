import { cache } from "react";
import { auth } from "@/auth";
import { BodyLimitError, readBoundedText } from "@/lib/bounded-body";

/** The session, decoded once per server render (layout, page and metadata share it). */
export const getSession = cache(() => auth());

export async function getAuthenticatedUserId(): Promise<string | null> {
	const session = await getSession();
	return session?.user?.id ?? null;
}

export function jsonError(message: string, status: number): Response {
	return Response.json({ error: message }, { status });
}

export async function parseJson<T>(
	request: Request,
	schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false } },
): Promise<T | null> {
	try {
		const input: unknown = await request.json();
		const result = schema.safeParse(input);
		return result.success ? result.data : null;
	} catch {
		return null;
	}
}

/** Parse a JSON body read with a byte cap, distinguishing an oversized body (413) from invalid input (400). */
export async function readJsonBody<T>(
	request: Request,
	schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false } },
	limit: number,
): Promise<{ ok: true; data: T } | { ok: false; status: 400 | 413 }> {
	try {
		const result = schema.safeParse(JSON.parse(await readBoundedText(request, limit)));
		return result.success ? { ok: true, data: result.data } : { ok: false, status: 400 };
	} catch (error) {
		return { ok: false, status: error instanceof BodyLimitError ? 413 : 400 };
	}
}
