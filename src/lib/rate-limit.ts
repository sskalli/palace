import { createHash } from "node:crypto";

/**
 * Fixed-window counters. Implementations must be atomic across processes/instances: two concurrent
 * `consume` calls for the same key and window must observe distinct counts. A Redis implementation is
 * `INCR key:window` + `EXPIRE` (or `@upstash/ratelimit`'s fixed window); this interface is the swap point.
 */
export interface RateLimiter {
	/** Count one event in the current window and return the new total. */
	consume(key: string, windowSeconds: number): Promise<{ count: number; retryAfterSeconds: number }>;
	/** Events counted in the current window, without counting another. */
	peek(key: string, windowSeconds: number): Promise<number>;
	/** Forget every window for this key (e.g. failures after a successful login). */
	reset(key: string): Promise<void>;
}

/** In-process limiter for tests and as a reference implementation. Not shared across instances. */
export class MemoryRateLimiter implements RateLimiter {
	private readonly buckets = new Map<string, number>();
	constructor(private readonly now: () => number = Date.now) {}

	private windowKey(key: string, windowSeconds: number) {
		const start = Math.floor(this.now() / 1000 / windowSeconds) * windowSeconds;
		return {
			id: `${key}@${start}`,
			retryAfterSeconds: Math.max(1, Math.ceil(start + windowSeconds - this.now() / 1000)),
		};
	}

	async consume(key: string, windowSeconds: number) {
		const { id, retryAfterSeconds } = this.windowKey(key, windowSeconds);
		const count = (this.buckets.get(id) ?? 0) + 1;
		this.buckets.set(id, count);
		return { count, retryAfterSeconds };
	}

	async peek(key: string, windowSeconds: number) {
		return this.buckets.get(this.windowKey(key, windowSeconds).id) ?? 0;
	}

	async reset(key: string) {
		for (const id of [...this.buckets.keys()]) if (id.startsWith(`${key}@`)) this.buckets.delete(id);
	}
}

let limiter: RateLimiter | null = null;

/** The active limiter; Postgres by default (loaded lazily so tests can swap it without a database). */
export async function getRateLimiter(): Promise<RateLimiter> {
	limiter ??= new (await import("@/lib/rate-limit-postgres")).PostgresRateLimiter();
	return limiter;
}

/** Replace the limiter (tests, or a future Redis implementation). Pass null to restore the default. */
export function setRateLimiter(next: RateLimiter | null): void {
	limiter = next;
}

/** Every budget in one place. `limit` is the number of events allowed per window. */
export const RATE_LIMITS = {
	/** Authenticated resource API, per account across all endpoints. */
	api: { limit: 300, windowSeconds: 60 },
	/** Per personal access token (or future OAuth credential), within the account budget. */
	apiCredential: { limit: 120, windowSeconds: 60 },
	/** Per client IP (or IPv6 /64) across all accounts. */
	apiIp: { limit: 600, windowSeconds: 60 },
	/** Markdown exports, per account, in addition to `api`. */
	export: { limit: 10, windowSeconds: 10 * 60 },
	/** Share requests (each looks up a recipient by email), per account, in addition to `api`. */
	shareLookup: { limit: 30, windowSeconds: 10 * 60 },
	/** All password attempts from one IP (or /64). */
	loginIp: { limit: 30, windowSeconds: 15 * 60 },
	/** Failed password attempts from one IP: a challenge is required once `limit` is reached. */
	loginFailIp: { limit: 5, windowSeconds: 15 * 60 },
	/** Failed attempts per normalized email: a challenge is required once `limit` is reached. */
	loginFailAccount: { limit: 3, windowSeconds: 15 * 60 },
	/**
	 * Progressive lockout tiers, keyed per email + client IP: reaching any tier blocks that email from that
	 * IP until the window ends. Keying on the pair means nobody can lock another person out of their account.
	 */
	loginLockShort: { limit: 10, windowSeconds: 15 * 60 },
	loginLockMedium: { limit: 20, windowSeconds: 60 * 60 },
	loginLockLong: { limit: 50, windowSeconds: 24 * 60 * 60 },
	/**
	 * Account-wide backstop against distributed guessing, used only when Turnstile is not configured
	 * (with Turnstile, account-wide failures require a challenge instead of locking the account).
	 */
	loginLockAccountBackstop: { limit: 100, windowSeconds: 24 * 60 * 60 },
	/** Invalid bearer credentials per client IP; checked before any token lookup hits the database. */
	apiAuthFailIp: { limit: 20, windowSeconds: 15 * 60 },
	/** Registration attempts per IP. */
	registerIp: { limit: 5, windowSeconds: 60 * 60 },
	registerIpDaily: { limit: 20, windowSeconds: 24 * 60 * 60 },
} as const;

export type RatePolicy = keyof typeof RATE_LIMITS;

/** Identities (IPs, emails, user IDs) are hashed so limiter rows never hold personal data. */
export function rateLimitKey(policy: RatePolicy, identity: string): string {
	return `${policy}:${createHash("sha256").update(identity).digest("base64url").slice(0, 32)}`;
}

export interface RateLimitDecision {
	allowed: boolean;
	count: number;
	limit: number;
	retryAfterSeconds: number;
}

export async function consumeRateLimit(policy: RatePolicy, identity: string): Promise<RateLimitDecision> {
	const { limit, windowSeconds } = RATE_LIMITS[policy];
	const { count, retryAfterSeconds } = await (
		await getRateLimiter()
	).consume(rateLimitKey(policy, identity), windowSeconds);
	return { allowed: count <= limit, count, limit, retryAfterSeconds };
}

export async function peekRateLimit(policy: RatePolicy, identity: string): Promise<number> {
	return (await getRateLimiter()).peek(rateLimitKey(policy, identity), RATE_LIMITS[policy].windowSeconds);
}

export async function resetRateLimit(policy: RatePolicy, identity: string): Promise<void> {
	await (await getRateLimiter()).reset(rateLimitKey(policy, identity));
}

export function rateLimitedResponse(retryAfterSeconds: number, message = "Too many requests. Please try again later.") {
	return Response.json(
		{ error: message, code: "RATE_LIMITED" },
		{ status: 429, headers: { "Retry-After": String(retryAfterSeconds), "Cache-Control": "no-store" } },
	);
}

export function limiterUnavailableResponse() {
	return Response.json(
		{ error: "Service temporarily unavailable. Please try again.", code: "RATE_LIMIT_UNAVAILABLE" },
		{ status: 503, headers: { "Retry-After": "30", "Cache-Control": "no-store" } },
	);
}

/**
 * Consume `policy` for `identity`; returns a 429/503 Response to send, or null to continue.
 * Fails closed: if the limiter store is down, the request is refused rather than left unlimited.
 */
export async function enforceRateLimit(policy: RatePolicy, identity: string): Promise<Response | null> {
	try {
		const decision = await consumeRateLimit(policy, identity);
		return decision.allowed ? null : rateLimitedResponse(decision.retryAfterSeconds);
	} catch (error) {
		console.error("Rate limiter unavailable", error instanceof Error ? error.message : error);
		return limiterUnavailableResponse();
	}
}
