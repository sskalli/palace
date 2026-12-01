import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ session: vi.fn(), findToken: vi.fn(), touch: vi.fn() }));
vi.mock("@/lib/http", () => ({ getAuthenticatedUserId: mocks.session }));
vi.mock("@/lib/prisma", () => ({
	prisma: { apiToken: { findUnique: mocks.findToken, updateMany: mocks.touch } },
}));
import { apiRoute, json, readJson } from "@/lib/api/handler";
import { assertSameOrigin, authenticate } from "@/lib/api/auth";
import { generateToken, hashToken, looksLikePersonalAccessToken } from "@/lib/api/tokens";
import { ApiError } from "@/lib/api/errors";
import { z } from "zod";
import { MemoryRateLimiter, RATE_LIMITS, setRateLimiter } from "@/lib/rate-limit";

const origin = "https://palace.example";
const tokenRow = (overrides = {}) => ({
	id: "token-id",
	userId: "token-owner",
	scopes: ["read"],
	expiresAt: null,
	revokedAt: null,
	lastUsedAt: null,
	...overrides,
});
const bearer = (token = generateToken().token) => ({ Authorization: `Bearer ${token}` });

beforeEach(() => {
	vi.resetAllMocks();
	mocks.session.mockResolvedValue("cookie-user");
	mocks.touch.mockResolvedValue({ count: 1 });
});

async function rejection(work: Promise<unknown>) {
	const error = await work.then(
		() => null,
		(cause: unknown) => cause,
	);
	expect(error).toBeInstanceOf(ApiError);
	return error as ApiError;
}

describe("personal access tokens", () => {
	it("are 256-bit, prefixed and stored only as a SHA-256 digest", () => {
		const a = generateToken();
		const b = generateToken();
		expect(a.token).toMatch(/^palace_pat_[A-Za-z0-9_-]{43}$/);
		expect(a.token).not.toBe(b.token);
		expect(a.tokenHash).toBe(hashToken(a.token));
		expect(a.tokenHash).toMatch(/^[0-9a-f]{64}$/);
		expect(a.displayHint).toBe(a.token.slice(0, 15));
		expect(looksLikePersonalAccessToken(a.token)).toBe(true);
		expect(looksLikePersonalAccessToken(`${a.token}x`)).toBe(false);
	});
});

describe("authenticate", () => {
	it("uses the token's owner and never consults the cookie session for bearer requests", async () => {
		mocks.findToken.mockResolvedValue(tokenRow());
		const { token, tokenHash } = generateToken();
		const principal = await authenticate(new Request(origin, { headers: bearer(token) }));
		expect(principal).toMatchObject({ userId: "token-owner", method: "personal_access_token" });
		expect([...principal.scopes]).toEqual(["read"]);
		expect(mocks.findToken).toHaveBeenCalledWith(expect.objectContaining({ where: { tokenHash } }));
		expect(mocks.session).not.toHaveBeenCalled();
	});

	it("refuses bearer attempts from an IP after repeated invalid tokens, before any token lookup", async () => {
		setRateLimiter(new MemoryRateLimiter());
		vi.stubEnv("VERCEL", "1");
		try {
			const headers = (ip: string) => ({ ...bearer(), "x-forwarded-for": ip });
			mocks.findToken.mockResolvedValue(null);
			for (let i = 0; i < RATE_LIMITS.apiAuthFailIp.limit; i++)
				expect(
					(await rejection(authenticate(new Request(origin, { headers: headers("203.0.113.9") })))).status,
				).toBe(401);
			mocks.findToken.mockClear();
			const blocked = await rejection(authenticate(new Request(origin, { headers: headers("203.0.113.9") })));
			expect(blocked.status).toBe(429);
			expect(mocks.findToken).not.toHaveBeenCalled();
			// Other clients are unaffected.
			mocks.findToken.mockResolvedValue(tokenRow());
			expect(await authenticate(new Request(origin, { headers: headers("192.0.2.4") }))).toMatchObject({
				userId: "token-owner",
			});
		} finally {
			setRateLimiter(null);
			vi.unstubAllEnvs();
		}
	});

	it("rejects unknown, expired, revoked and malformed bearer credentials without cookie fallback", async () => {
		for (const row of [
			null,
			tokenRow({ expiresAt: new Date(Date.now() - 1000) }),
			tokenRow({ revokedAt: new Date() }),
		]) {
			mocks.findToken.mockResolvedValueOnce(row);
			const error = await rejection(authenticate(new Request(origin, { headers: bearer() })));
			expect(error.status).toBe(401);
			expect(error.headers?.["WWW-Authenticate"]).toContain('error="invalid_token"');
		}
		for (const header of ["Bearer", "Basic abc", "Bearer not-a-palace-token"]) {
			const error = await rejection(authenticate(new Request(origin, { headers: { Authorization: header } })));
			expect(error.status).toBe(401);
		}
		expect(mocks.session).not.toHaveBeenCalled();
	});

	it("ignores unknown scopes stored on a token", async () => {
		mocks.findToken.mockResolvedValue(tokenRow({ scopes: ["read", "admin"] }));
		expect([...(await authenticate(new Request(origin, { headers: bearer() }))).scopes]).toEqual(["read"]);
	});

	it("falls back to the session cookie only when there is no Authorization header", async () => {
		expect(await authenticate(new Request(origin))).toMatchObject({ userId: "cookie-user", method: "session" });
		mocks.session.mockResolvedValue(null);
		expect((await rejection(authenticate(new Request(origin)))).status).toBe(401);
		mocks.session.mockResolvedValue("cookie-user");
		expect((await rejection(authenticate(new Request(origin), { allowSession: false }))).status).toBe(401);
	});
});

describe("same-origin enforcement for cookie mutations", () => {
	const post = (headers: Record<string, string>) =>
		new Request(`${origin}/api/v1/notes`, { method: "POST", headers });

	it("accepts same-origin fetch metadata or a matching Origin", () => {
		expect(() => assertSameOrigin(post({ "Sec-Fetch-Site": "same-origin" }))).not.toThrow();
		expect(() => assertSameOrigin(post({ Origin: origin }))).not.toThrow();
		expect(() => assertSameOrigin(new Request(origin))).not.toThrow();
	});

	it("rejects cross-site, same-site, missing and opaque origins", () => {
		for (const headers of <Array<Record<string, string>>>[
			{ "Sec-Fetch-Site": "cross-site", Origin: origin },
			{ "Sec-Fetch-Site": "same-site" },
			{ Origin: "https://evil.example" },
			{ Origin: "null" },
			{},
		]) {
			expect(() => assertSameOrigin(post(headers))).toThrow(ApiError);
		}
	});
});

describe("apiRoute gate", () => {
	const handler = vi.fn(async () => json({ ok: true }));
	const writeRoute = apiRoute({ scope: "write" }, handler);
	const sessionOnlyRoute = apiRoute({ scope: "write", sessionOnly: true }, handler);

	it("enforces token scopes with an insufficient_scope challenge", async () => {
		mocks.findToken.mockResolvedValue(tokenRow({ scopes: ["read"] }));
		const response = await writeRoute(new Request(origin, { method: "POST", headers: bearer() }));
		expect(response.status).toBe(403);
		expect((await response.json()).error.code).toBe("insufficient_scope");
		expect(response.headers.get("WWW-Authenticate")).toContain('scope="write"');
		expect(handler).not.toHaveBeenCalled();
	});

	it("keeps session-only operations away from tokens, even with write scope", async () => {
		mocks.findToken.mockResolvedValue(tokenRow({ scopes: ["read", "write"] }));
		const response = await sessionOnlyRoute(new Request(origin, { method: "DELETE", headers: bearer() }));
		expect(response.status).toBe(403);
		expect(handler).not.toHaveBeenCalled();
	});

	it("lets tokens mutate without Origin headers but requires them for cookies", async () => {
		mocks.findToken.mockResolvedValue(tokenRow({ scopes: ["read", "write"] }));
		expect((await writeRoute(new Request(origin, { method: "POST", headers: bearer() }))).status).toBe(200);
		expect((await writeRoute(new Request(origin, { method: "POST" }))).status).toBe(403);
		expect(
			(await sessionOnlyRoute(new Request(origin, { method: "DELETE", headers: { Origin: origin } }))).status,
		).toBe(200);
	});

	it("fails closed with a generic 500 when token lookup is unavailable", async () => {
		const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
		mocks.findToken.mockRejectedValue(new Error("connection refused to db.internal:5432"));
		const response = await writeRoute(new Request(origin, { headers: bearer() }));
		expect(response.status).toBe(500);
		expect(await response.text()).not.toContain("db.internal");
		expect(handler).not.toHaveBeenCalled();
		spy.mockRestore();
	});

	it("returns errors in the documented format with no-store caching", async () => {
		mocks.session.mockResolvedValue(null);
		const response = await writeRoute(new Request(origin));
		expect(response.status).toBe(401);
		expect(response.headers.get("Cache-Control")).toBe("no-store");
		expect(await response.json()).toEqual({ error: { code: "unauthorized", message: expect.any(String) } });
	});
});

describe("readJson", () => {
	const schema = z.object({ name: z.string().max(3) }).strict();
	const body = (text: string, type = "application/json") =>
		new Request(origin, { method: "POST", headers: { "Content-Type": type }, body: text });

	it("requires JSON, bounds the size and reports validation details", async () => {
		expect((await rejection(readJson(body("{}", "text/plain"), schema))).status).toBe(415);
		expect((await rejection(readJson(body(JSON.stringify({ name: "x".repeat(50) })), schema, 10))).status).toBe(
			413,
		);
		expect((await rejection(readJson(body("{"), schema))).status).toBe(400);
		const invalid = await rejection(readJson(body(JSON.stringify({ name: "long", extra: 1 })), schema));
		expect(invalid.details?.map((detail) => detail.path)).toContain("name");
		expect(await readJson(body(JSON.stringify({ name: "ok" })), schema)).toEqual({ name: "ok" });
	});
});
