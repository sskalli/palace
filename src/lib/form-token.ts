import { createHmac, timingSafeEqual } from "node:crypto";

/** Humans need a few seconds to fill in the form; scripts posting instantly are rejected. */
export const FORM_MIN_AGE_MS = 3_000;
/** Old tokens are refused so one harvested token cannot be replayed indefinitely. */
export const FORM_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export type FormTokenCheck = "ok" | "too_fast" | "expired" | "invalid";

function secret(): string {
	const value = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET;
	if (!value) throw new Error("AUTH_SECRET is required to sign registration forms.");
	return value;
}

function sign(purpose: string, issuedAt: number): string {
	return createHmac("sha256", secret()).update(`palace-form:${purpose}:${issuedAt}`).digest("base64url");
}

/** `<issuedAtMs>.<hmac>`: lets the server check when the form was rendered without storing state. */
export function issueFormToken(purpose = "register", now = Date.now()): string {
	return `${now}.${sign(purpose, now)}`;
}

export function checkFormToken(token: unknown, purpose = "register", now = Date.now()): FormTokenCheck {
	if (typeof token !== "string" || token.length > 128) return "invalid";
	const match = /^(\d{1,16})\.([A-Za-z0-9_-]{43})$/.exec(token);
	if (!match) return "invalid";
	const issuedAt = Number(match[1]);
	const expected = Buffer.from(sign(purpose, issuedAt));
	const actual = Buffer.from(match[2]);
	if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return "invalid";
	const age = now - issuedAt;
	if (age < FORM_MIN_AGE_MS) return "too_fast";
	if (age > FORM_MAX_AGE_MS) return "expired";
	return "ok";
}
