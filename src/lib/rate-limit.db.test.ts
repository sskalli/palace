/**
 * Opt-in integration test against a real, migrated Postgres. Skipped unless RATE_LIMIT_TEST_DATABASE_URL
 * points at a LOCAL database whose name ends in `_test` (it writes and deletes limiter rows).
 */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/prisma", async () => {
	const value = process.env.RATE_LIMIT_TEST_DATABASE_URL;
	if (!value) return { prisma: {} };
	const url = new URL(value);
	if (!["127.0.0.1", "localhost"].includes(url.hostname) || !url.pathname.endsWith("_test"))
		throw new Error("Rate limiter integration tests require a local *_test database");
	const { PrismaClient } = await import("@prisma/client");
	return { prisma: new PrismaClient({ datasources: { db: { url: value } } }) };
});
import { prisma } from "./prisma";
import { PostgresRateLimiter } from "./rate-limit-postgres";

const enabled = Boolean(process.env.RATE_LIMIT_TEST_DATABASE_URL);
const key = `test:${randomUUID()}`;

describe.skipIf(!enabled)("PostgresRateLimiter against Postgres", () => {
	const limiter = new PostgresRateLimiter(prisma, 0);
	afterAll(async () => {
		await limiter.reset(key);
		await prisma.$disconnect();
	});

	it("hands out distinct counts to concurrent consumers", async () => {
		const results = await Promise.all(Array.from({ length: 40 }, () => limiter.consume(key, 3600)));
		expect(results.map((result) => result.count).sort((a, b) => a - b)).toEqual(
			Array.from({ length: 40 }, (_, index) => index + 1),
		);
		expect(await limiter.peek(key, 3600)).toBe(40);
	});

	it("resets and cleans up expired windows", async () => {
		await limiter.reset(key);
		expect(await limiter.peek(key, 3600)).toBe(0);
		await prisma.$executeRaw`INSERT INTO "RateLimitBucket" ("key", "windowStart", "count", "expiresAt")
			VALUES (${key}, now() - interval '2 hours', 5, now() - interval '1 hour')`;
		await limiter.cleanupExpired();
		const rows = await prisma.$queryRaw<Array<{ n: number }>>`
			SELECT COUNT(*)::int AS n FROM "RateLimitBucket" WHERE "key" = ${key}`;
		expect(rows[0].n).toBe(0);
	});
});
