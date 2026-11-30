import { prisma } from "@/lib/prisma";
import type { RateLimiter } from "@/lib/rate-limit";

type RateRow = { count: number; retryAfter: number };

/** Postgres-backed limiter: one row per key+window, incremented by a single atomic upsert. */
export class PostgresRateLimiter implements RateLimiter {
	constructor(
		private readonly db: Pick<typeof prisma, "$queryRaw" | "$executeRaw"> = prisma,
		/** Fraction of `consume` calls that also delete a bounded batch of expired rows. */
		private readonly cleanupProbability = 0.02,
	) {}

	async consume(key: string, windowSeconds: number) {
		// Windows are aligned to the database clock so every instance agrees on the boundaries.
		const rows = await this.db.$queryRaw<RateRow[]>`
			WITH w AS (
				SELECT to_timestamp(floor(extract(epoch FROM clock_timestamp()) / ${windowSeconds}::int) * ${windowSeconds}::int) AS start
			)
			INSERT INTO "RateLimitBucket" ("key", "windowStart", "count", "expiresAt")
			SELECT ${key}, w.start, 1, w.start + ${windowSeconds}::int * interval '1 second' FROM w
			ON CONFLICT ("key", "windowStart") DO UPDATE SET "count" = "RateLimitBucket"."count" + 1
			RETURNING "count", GREATEST(1, CEIL(EXTRACT(EPOCH FROM ("expiresAt" - clock_timestamp()))))::int AS "retryAfter"`;
		const row = rows[0];
		if (!row) throw new Error("Rate limiter returned no row");
		if (Math.random() < this.cleanupProbability) await this.cleanupExpired().catch(() => undefined);
		return { count: Number(row.count), retryAfterSeconds: Number(row.retryAfter) };
	}

	async peek(key: string, windowSeconds: number) {
		const rows = await this.db.$queryRaw<Array<{ count: number }>>`
			SELECT COALESCE(SUM("count"), 0)::int AS "count" FROM "RateLimitBucket"
			WHERE "key" = ${key}
				AND "windowStart" = to_timestamp(floor(extract(epoch FROM clock_timestamp()) / ${windowSeconds}::int) * ${windowSeconds}::int)`;
		return Number(rows[0]?.count ?? 0);
	}

	async reset(key: string) {
		await this.db.$executeRaw`DELETE FROM "RateLimitBucket" WHERE "key" = ${key}`;
	}

	/** Opportunistic, bounded cleanup so the table stays small without a cron job. */
	async cleanupExpired(batch = 500) {
		return this.db.$executeRaw`
			DELETE FROM "RateLimitBucket" WHERE ctid = ANY(ARRAY(
				SELECT ctid FROM "RateLimitBucket" WHERE "expiresAt" < clock_timestamp() LIMIT ${batch}::int
			))`;
	}
}
