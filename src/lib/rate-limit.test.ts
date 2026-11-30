import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import {
	consumeRateLimit,
	enforceRateLimit,
	MemoryRateLimiter,
	peekRateLimit,
	RATE_LIMITS,
	rateLimitKey,
	resetRateLimit,
	setRateLimiter,
} from "./rate-limit";
import { PostgresRateLimiter } from "./rate-limit-postgres";

let now = Date.UTC(2026, 10, 28, 12, 0, 0);
beforeEach(() => setRateLimiter(new MemoryRateLimiter(() => now)));
afterEach(() => setRateLimiter(null));

describe("rate limit policies", () => {
	it("allows exactly `limit` events per window, then reports the retry delay", async () => {
		const { limit } = RATE_LIMITS.registerIp;
		for (let i = 0; i < limit; i++)
			expect((await consumeRateLimit("registerIp", "ip4:1.2.3.4")).allowed).toBe(true);
		const blocked = await consumeRateLimit("registerIp", "ip4:1.2.3.4");
		expect(blocked).toMatchObject({ allowed: false, count: limit + 1, limit });
		expect(blocked.retryAfterSeconds).toBe(3600);
		expect((await consumeRateLimit("registerIp", "ip4:5.6.7.8")).allowed).toBe(true);
	});

	it("starts a fresh count in the next window", async () => {
		for (let i = 0; i < 6; i++) await consumeRateLimit("registerIp", "a");
		now += RATE_LIMITS.registerIp.windowSeconds * 1000;
		expect(await peekRateLimit("registerIp", "a")).toBe(0);
		expect((await consumeRateLimit("registerIp", "a")).allowed).toBe(true);
	});

	it("peeks without counting and resets every window of a key", async () => {
		await consumeRateLimit("loginFailAccount", "user@example.org");
		expect(await peekRateLimit("loginFailAccount", "user@example.org")).toBe(1);
		expect(await peekRateLimit("loginFailAccount", "user@example.org")).toBe(1);
		await resetRateLimit("loginFailAccount", "user@example.org");
		expect(await peekRateLimit("loginFailAccount", "user@example.org")).toBe(0);
	});

	it("never stores raw identities in keys", () => {
		const key = rateLimitKey("loginFailAccount", "private@example.org");
		expect(key).toMatch(/^loginFailAccount:[A-Za-z0-9_-]{32}$/);
		expect(key).not.toContain("private");
	});

	it("returns 429 with Retry-After once the budget is spent", async () => {
		for (let i = 0; i < RATE_LIMITS.registerIp.limit; i++)
			expect(await enforceRateLimit("registerIp", "x")).toBeNull();
		const response = await enforceRateLimit("registerIp", "x");
		expect(response?.status).toBe(429);
		expect(response?.headers.get("Retry-After")).toBe("3600");
		expect((await response?.json()).code).toBe("RATE_LIMITED");
	});

	it("fails closed with 503 when the limiter store is unavailable", async () => {
		setRateLimiter({
			consume: () => Promise.reject(new Error("down")),
			peek: () => Promise.reject(new Error("down")),
			reset: () => Promise.reject(new Error("down")),
		});
		const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
		expect((await enforceRateLimit("api", "user"))?.status).toBe(503);
		log.mockRestore();
	});
});

describe("PostgresRateLimiter", () => {
	it("counts with a single atomic upsert keyed on key + window", async () => {
		const db = { $queryRaw: vi.fn().mockResolvedValue([{ count: 3, retryAfter: 42 }]), $executeRaw: vi.fn() };
		const limiter = new PostgresRateLimiter(db as never, 0);
		expect(await limiter.consume("k", 60)).toEqual({ count: 3, retryAfterSeconds: 42 });
		const sql = (db.$queryRaw.mock.calls[0][0] as TemplateStringsArray).join("?");
		expect(sql).toContain('INSERT INTO "RateLimitBucket"');
		expect(sql).toContain('ON CONFLICT ("key", "windowStart") DO UPDATE');
		expect(db.$executeRaw).not.toHaveBeenCalled();
	});

	it("opportunistically deletes a bounded batch of expired rows", async () => {
		const db = { $queryRaw: vi.fn().mockResolvedValue([{ count: 1, retryAfter: 60 }]), $executeRaw: vi.fn() };
		db.$executeRaw.mockResolvedValue(0);
		await new PostgresRateLimiter(db as never, 1).consume("k", 60);
		const sql = (db.$executeRaw.mock.calls[0][0] as TemplateStringsArray).join("?");
		expect(sql).toContain('DELETE FROM "RateLimitBucket"');
		expect(sql).toContain('"expiresAt" < clock_timestamp() LIMIT');
	});

	it("does not fail the request when cleanup fails", async () => {
		const db = {
			$queryRaw: vi.fn().mockResolvedValue([{ count: 1, retryAfter: 60 }]),
			$executeRaw: vi.fn().mockRejectedValue(new Error("lock timeout")),
		};
		await expect(new PostgresRateLimiter(db as never, 1).consume("k", 60)).resolves.toMatchObject({ count: 1 });
	});
});
