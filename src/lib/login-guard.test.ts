import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ compare: vi.fn() }));
vi.mock("bcryptjs", () => ({ compare: mocks.compare }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import { DUMMY_PASSWORD_HASH, guardedLogin, type LoginUser } from "./login-guard";
import { MemoryRateLimiter, RATE_LIMITS, setRateLimiter } from "./rate-limit";
import { setTurnstileFetch } from "./turnstile";

const user: LoginUser = { id: "u1", email: "ada@example.org", name: "Ada", passwordHash: "$2b$12$real" };
const turnstile = vi.fn();
let now = Date.UTC(2026, 10, 28, 12);

function attempt(
	overrides: Partial<Parameters<typeof guardedLogin>[0]> = {},
	find: (email: string) => Promise<LoginUser | null> = async () => user,
) {
	return guardedLogin(
		{
			email: "ada@example.org",
			password: "wrong",
			headers: new Headers({ "x-forwarded-for": "203.0.113.7" }),
			...overrides,
		},
		find,
	);
}

async function failTimes(count: number, overrides: Partial<Parameters<typeof guardedLogin>[0]> = {}) {
	for (let i = 0; i < count; i++) await attempt(overrides).catch(() => undefined);
}

beforeEach(() => {
	vi.stubEnv("VERCEL", "1");
	vi.stubEnv("TURNSTILE_SECRET_KEY", "");
	setRateLimiter(new MemoryRateLimiter(() => now));
	turnstile.mockReset();
	setTurnstileFetch(turnstile);
	mocks.compare.mockReset();
	mocks.compare.mockImplementation(async (password: string) => password === "right");
});
afterEach(() => {
	vi.unstubAllEnvs();
	setRateLimiter(null);
	setTurnstileFetch(null);
});

describe("guarded credential login", () => {
	it("returns the user without its password hash on success", async () => {
		expect(await attempt({ password: "right" })).toEqual({ id: "u1", email: "ada@example.org", name: "Ada" });
	});

	it("runs bcrypt against a dummy hash for unknown emails and fails generically", async () => {
		await expect(attempt({ password: "right" }, async () => null)).rejects.toMatchObject({ code: "credentials" });
		expect(mocks.compare).toHaveBeenCalledWith("right", DUMMY_PASSWORD_HASH);
	});

	it("rejects unknown and known emails with the same code", async () => {
		const unknown = await attempt({}, async () => null).catch((error) => error.code);
		const known = await attempt().catch((error) => error.code);
		expect(unknown).toBe(known);
	});

	it("limits all attempts per IP", async () => {
		await failTimes(RATE_LIMITS.loginIp.limit, { email: "rotating@example.org" });
		await expect(attempt({ email: "fresh@example.org", password: "right" })).rejects.toMatchObject({
			code: "rate_limited",
		});
	});

	const fromIp = (ip: string) => ({ headers: new Headers({ "x-forwarded-for": ip }) });

	it("locks an email progressively, but only from the IP that keeps failing", async () => {
		await failTimes(RATE_LIMITS.loginLockShort.limit);
		// Even the right password is refused from that IP while locked, and bcrypt is not run.
		mocks.compare.mockClear();
		await expect(attempt({ password: "right" })).rejects.toMatchObject({ code: "rate_limited" });
		expect(mocks.compare).not.toHaveBeenCalled();
		// The owner, from their own IP, is not affected.
		expect(await attempt({ password: "right", ...fromIp("192.0.2.1") })).toMatchObject({ id: "u1" });
		// The short tier expires; the medium tier still has budget left.
		now += RATE_LIMITS.loginLockShort.windowSeconds * 1000;
		expect(await attempt({ password: "right" })).toMatchObject({ id: "u1" });
	});

	it("does not let failures spread across many IPs lock the owner out", async () => {
		for (let i = 0; i < RATE_LIMITS.loginLockLong.limit; i++)
			await attempt(fromIp(`198.51.100.${i}`)).catch(() => undefined);
		expect(await attempt({ password: "right", ...fromIp("192.0.2.1") })).toMatchObject({ id: "u1" });
	});

	it("without Turnstile, stops distributed guessing at the account-wide backstop", async () => {
		for (let i = 0; i < RATE_LIMITS.loginLockAccountBackstop.limit; i++)
			await attempt(fromIp(`198.51.${Math.floor(i / 200)}.${i % 200}`)).catch(() => undefined);
		await expect(attempt({ password: "right", ...fromIp("192.0.2.1") })).rejects.toMatchObject({
			code: "rate_limited",
		});
	});

	it("clears account failures after a successful login", async () => {
		await failTimes(RATE_LIMITS.loginLockShort.limit - 1);
		await attempt({ password: "right" });
		await failTimes(RATE_LIMITS.loginLockShort.limit - 1);
		expect(await attempt({ password: "right" })).toMatchObject({ id: "u1" });
	});

	it("never asks for a challenge when Turnstile is not configured", async () => {
		await failTimes(RATE_LIMITS.loginFailAccount.limit + 1);
		await expect(attempt()).rejects.toMatchObject({ code: "credentials" });
	});

	describe("with Turnstile configured", () => {
		beforeEach(() => {
			vi.stubEnv("TURNSTILE_SECRET_KEY", "secret");
			vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "site-key");
		});

		it("does not challenge the first attempts", async () => {
			expect(await attempt({ password: "right" })).toMatchObject({ id: "u1" });
			expect(turnstile).not.toHaveBeenCalled();
		});

		it("tells the form to show a challenge once the account failure threshold is reached", async () => {
			await failTimes(RATE_LIMITS.loginFailAccount.limit - 1);
			await expect(attempt()).rejects.toMatchObject({ code: "credentials_challenge" });
			mocks.compare.mockClear();
			await expect(attempt({ password: "right" })).rejects.toMatchObject({ code: "challenge_required" });
			expect(mocks.compare).not.toHaveBeenCalled();
		});

		it("requires a challenge after repeated failures from one IP across accounts", async () => {
			for (let i = 0; i < RATE_LIMITS.loginFailIp.limit; i++)
				await attempt({ email: `user${i}@example.org` }).catch(() => undefined);
			await expect(attempt({ email: "other@example.org", password: "right" })).rejects.toMatchObject({
				code: "challenge_required",
			});
		});

		it("never locks the account itself; distributed failures only require a challenge", async () => {
			for (let i = 0; i < RATE_LIMITS.loginLockAccountBackstop.limit; i++)
				await attempt({ ...fromIp(`198.51.${Math.floor(i / 200)}.${i % 200}`), turnstileToken: "t" }).catch(
					() => undefined,
				);
			turnstile.mockResolvedValue(Response.json({ success: true, action: "login" }));
			expect(await attempt({ password: "right", turnstileToken: "good", ...fromIp("192.0.2.1") })).toMatchObject({
				id: "u1",
			});
		});

		it("accepts a verified challenge token and rejects a failed one", async () => {
			await failTimes(RATE_LIMITS.loginFailAccount.limit);
			turnstile.mockResolvedValueOnce(Response.json({ success: false }));
			await expect(attempt({ password: "right", turnstileToken: "bad" })).rejects.toMatchObject({
				code: "challenge_required",
			});
			turnstile.mockResolvedValueOnce(Response.json({ success: true, action: "login" }));
			expect(await attempt({ password: "right", turnstileToken: "good" })).toMatchObject({ id: "u1" });
			expect(Object.fromEntries(turnstile.mock.calls[1][1].body)).toMatchObject({
				response: "good",
				remoteip: "203.0.113.7",
			});
		});
	});
});
