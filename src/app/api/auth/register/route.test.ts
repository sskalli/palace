import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ hash: vi.fn(), create: vi.fn() }));
vi.mock("bcryptjs", () => ({ hash: mocks.hash }));
vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { user: { create: mocks.create } } }));
import { POST } from "./route";
import { issueFormToken } from "@/lib/form-token";
import { MemoryRateLimiter, RATE_LIMITS, setRateLimiter } from "@/lib/rate-limit";
import { setTurnstileFetch } from "@/lib/turnstile";
import { setBreachFetch } from "@/lib/breached-password";

const turnstile = vi.fn();
const validBody = () => ({
	email: "Ada@Example.org",
	name: "Ada",
	password: "correct horse battery",
	formToken: issueFormToken("register", Date.now() - 10_000),
});
const breach = vi.fn();
const request = (body: unknown, ip = "203.0.113.7", site = "same-origin") =>
	new Request("http://localhost/api/auth/register", {
		method: "POST",
		headers: { "content-type": "application/json", "x-forwarded-for": ip, "sec-fetch-site": site },
		body: typeof body === "string" ? body : JSON.stringify(body),
	});

beforeEach(() => {
	vi.stubEnv("AUTH_SECRET", "test-secret");
	vi.stubEnv("VERCEL", "1");
	vi.stubEnv("TURNSTILE_SECRET_KEY", "");
	setRateLimiter(new MemoryRateLimiter());
	setTurnstileFetch(turnstile);
	turnstile.mockReset();
	setBreachFetch(breach);
	breach.mockReset().mockResolvedValue(new Response(""));
	mocks.hash.mockReset().mockResolvedValue("hashed");
	mocks.create.mockReset().mockResolvedValue({ id: "new" });
});
afterEach(() => {
	vi.unstubAllEnvs();
	setRateLimiter(null);
	setTurnstileFetch(null);
	setBreachFetch(null);
});

describe("public registration", () => {
	it("creates an account with a normalized email", async () => {
		const response = await POST(request(validBody()));
		expect(response.status).toBe(202);
		expect(await response.json()).toEqual({ ok: true });
		expect(mocks.create).toHaveBeenCalledWith(
			expect.objectContaining({ data: { email: "ada@example.org", name: "Ada", passwordHash: "hashed" } }),
		);
	});

	it("answers identically when the email is already registered", async () => {
		const created = await POST(request(validBody()));
		mocks.create.mockRejectedValue(Object.assign(new Error("Unique"), { code: "P2002" }));
		const duplicate = await POST(request(validBody()));
		expect(duplicate.status).toBe(created.status);
		expect(await duplicate.json()).toEqual(await created.json());
		// Hashing happens either way so timing does not reveal existing accounts.
		expect(mocks.hash).toHaveBeenCalledTimes(2);
	});

	it("silently accepts but discards honeypot submissions", async () => {
		const response = await POST(request({ ...validBody(), website: "http://spam.example" }));
		expect(response.status).toBe(202);
		expect(mocks.hash).not.toHaveBeenCalled();
		expect(mocks.create).not.toHaveBeenCalled();
	});

	it("rejects forms submitted too quickly or without a valid signed timestamp, with a fresh token", async () => {
		const fast = await POST(request({ ...validBody(), formToken: issueFormToken() }));
		expect(fast.status).toBe(400);
		const body = await fast.json();
		expect(body.code).toBe("FORM_TOO_FAST");
		expect(body.formToken).toMatch(/^\d+\./);
		expect((await (await POST(request({ ...validBody(), formToken: "forged" }))).json()).code).toBe("FORM_EXPIRED");
		const { formToken: _omitted, ...withoutToken } = validBody();
		expect((await POST(request(withoutToken))).status).toBe(400);
		expect(mocks.create).not.toHaveBeenCalled();
	});

	it("enforces the password policy", async () => {
		const response = await POST(request({ ...validBody(), password: "password123" }));
		expect(response.status).toBe(400);
		expect((await response.json()).error).toContain("too common");
		expect(mocks.create).not.toHaveBeenCalled();
	});

	it("rejects passwords found in known breaches", async () => {
		const { createHash } = await import("node:crypto");
		const digest = createHash("sha1").update("correct horse battery").digest("hex").toUpperCase();
		breach.mockResolvedValueOnce(new Response(`${digest.slice(5)}:3`));
		const response = await POST(request(validBody()));
		expect(response.status).toBe(400);
		expect((await response.json()).error).toContain("data breach");
		expect(mocks.create).not.toHaveBeenCalled();
	});

	it("rejects cross-site registrations", async () => {
		const response = await POST(request(validBody(), "203.0.113.7", "cross-site"));
		expect(response.status).toBe(403);
		expect(mocks.create).not.toHaveBeenCalled();
	});

	it("limits registrations per IP before reading the body or hashing", async () => {
		for (let i = 0; i < RATE_LIMITS.registerIp.limit; i++) await POST(request(validBody()));
		mocks.hash.mockClear();
		const input = request(validBody());
		const response = await POST(input);
		expect(response.status).toBe(429);
		expect(response.headers.get("Retry-After")).toBeTruthy();
		expect(input.bodyUsed).toBe(false);
		expect(mocks.hash).not.toHaveBeenCalled();
		expect((await POST(request(validBody(), "198.51.100.9"))).status).toBe(202);
	});

	it("rejects oversized bodies with 413 before hashing", async () => {
		const response = await POST(request({ ...validBody(), name: "a".repeat(10 * 1024) }));
		expect(response.status).toBe(413);
		expect(mocks.hash).not.toHaveBeenCalled();
	});

	it("rejects unexpected fields", async () => {
		expect((await POST(request({ ...validBody(), admin: true }))).status).toBe(400);
	});

	describe("with Turnstile configured", () => {
		beforeEach(() => {
			vi.stubEnv("TURNSTILE_SECRET_KEY", "secret");
			vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "site-key");
		});

		it("requires a verified challenge", async () => {
			const missing = await POST(request(validBody()));
			expect(missing.status).toBe(400);
			expect((await missing.json()).code).toBe("CHALLENGE_FAILED");
			expect(turnstile).not.toHaveBeenCalled();

			turnstile.mockResolvedValueOnce(Response.json({ success: true, action: "register" }));
			expect((await POST(request({ ...validBody(), turnstileToken: "ok" }))).status).toBe(202);
			expect(Object.fromEntries(turnstile.mock.calls[0][1].body)).toMatchObject({ remoteip: "203.0.113.7" });
			expect(mocks.create).toHaveBeenCalledTimes(1);
		});
	});
});
