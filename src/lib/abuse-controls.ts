import type { Prisma } from "@prisma/client";
import { ApiError } from "@/lib/api/errors";
import type { Principal } from "@/lib/api/principal";
import { clientRateLimitId } from "@/lib/client-ip";
import { consumeRateLimit, peekRateLimit, RATE_LIMITS, type RatePolicy } from "@/lib/rate-limit";

function rateLimited(retryAfterSeconds: number): ApiError {
	return new ApiError(429, "rate_limited", "Too many requests. Please try again later.", undefined, {
		"Retry-After": String(retryAfterSeconds),
	});
}

/** Consume each budget; throw 429 for the first exhausted one, or 503 if the limiter store is down. */
async function consumeAll(budgets: Array<[RatePolicy, string]>): Promise<void> {
	let decisions;
	try {
		decisions = await Promise.all(budgets.map(([policy, identity]) => consumeRateLimit(policy, identity)));
	} catch (error) {
		// Fail closed: an unavailable limiter must not silently disable abuse protection.
		console.error("Rate limiter unavailable", error instanceof Error ? error.message : error);
		throw new ApiError(
			503,
			"service_unavailable",
			"Service temporarily unavailable. Please try again.",
			undefined,
			{
				"Retry-After": "30",
			},
		);
	}
	const blocked = decisions.filter((decision) => !decision.allowed);
	if (blocked.length) throw rateLimited(Math.max(...blocked.map((decision) => decision.retryAfterSeconds)));
}

/**
 * Request budget for the v1 API and MCP endpoint, called from `authorize()` after authentication.
 * Budgets: per account (all sessions and tokens together), per API token (a runaway script cannot use
 * the whole account budget), and per client IP (one host cannot drive many accounts at full speed).
 */
export async function enforceApiRateLimit(principal: Principal, request: Request): Promise<void> {
	await consumeAll([
		["api", `user:${principal.userId}`],
		...(principal.credentialId
			? [["apiCredential", `cred:${principal.credentialId}`] as [RatePolicy, string]]
			: []),
		["apiIp", clientRateLimitId(request.headers)],
	]);
}

/**
 * Refuses bearer authentication from an IP that recently sent too many invalid tokens, before the token
 * is looked up, so guessing or a misconfigured client cannot turn into unlimited database queries.
 */
export async function assertBearerAttemptsAllowed(request: Request): Promise<void> {
	let failures: number;
	try {
		failures = await peekRateLimit("apiAuthFailIp", clientRateLimitId(request.headers));
	} catch (error) {
		console.error("Rate limiter unavailable", error instanceof Error ? error.message : error);
		throw new ApiError(
			503,
			"service_unavailable",
			"Service temporarily unavailable. Please try again.",
			undefined,
			{
				"Retry-After": "30",
			},
		);
	}
	if (failures >= RATE_LIMITS.apiAuthFailIp.limit) throw rateLimited(RATE_LIMITS.apiAuthFailIp.windowSeconds);
}

/** Counts one invalid bearer credential against the client IP. */
export async function recordBearerFailure(request: Request): Promise<void> {
	await consumeAll([["apiAuthFailIp", clientRateLimitId(request.headers)]]);
}

/** Additional budget for expensive full-workspace ZIP exports. */
export async function enforceExportRateLimit(userId: string): Promise<void> {
	await consumeAll([["export", `user:${userId}`]]);
}

/** Budget for sharing, which looks accounts up by email: bounds probing which addresses have an account. */
export async function enforceShareLookupRateLimit(userId: string): Promise<void> {
	await consumeAll([["shareLookup", `user:${userId}`]]);
}

/** Generous for personal use; they bound how much storage one (possibly scripted) account can claim. */
export const ACCOUNT_LIMITS = { note: 5000, folder: 1000 } as const;

type CountClient = Pick<Prisma.TransactionClient, "note" | "folder">;

/**
 * Throws 409 `quota_exceeded` when adding `adding` records would exceed the account limit. A soft limit
 * (no row lock): concurrent creations can overshoot by at most the request concurrency, which the API
 * rate limit bounds. Archived notes count until permanently deleted.
 */
export async function enforceAccountQuota(
	db: CountClient,
	userId: string,
	kind: keyof typeof ACCOUNT_LIMITS,
	adding = 1,
): Promise<void> {
	const count =
		kind === "note" ? await db.note.count({ where: { userId } }) : await db.folder.count({ where: { userId } });
	const limit = ACCOUNT_LIMITS[kind];
	if (count + adding > limit)
		throw new ApiError(
			409,
			"quota_exceeded",
			`Your account has reached its limit of ${limit} ${kind}s. Delete some to add more.`,
		);
}
