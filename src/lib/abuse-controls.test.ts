import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ACCOUNT_LIMITS, enforceAccountQuota, enforceApiRateLimit, enforceExportRateLimit } from "./abuse-controls";
import { ApiError } from "./api/errors";
import type { Principal } from "./api/principal";
import { MemoryRateLimiter, RATE_LIMITS, setRateLimiter } from "./rate-limit";

const session = (userId: string): Principal => ({ userId, method: "session", scopes: new Set() });
const token = (userId: string, credentialId: string): Principal => ({
	userId,
	method: "personal_access_token",
	scopes: new Set(),
	credentialId,
});
const request = (ip = "203.0.113.7") =>
	new Request("http://localhost/api/v1/notes", { headers: { "x-forwarded-for": ip } });

beforeEach(() => vi.stubEnv("VERCEL", "1"));
afterEach(() => vi.unstubAllEnvs());

async function rejection(promise: Promise<unknown>): Promise<ApiError | undefined> {
	return promise.then(
		() => undefined,
		(error: ApiError) => error,
	);
}

it("applies a per-account budget across sessions and tokens", async () => {
	for (let i = 0; i < RATE_LIMITS.api.limit; i++)
		await enforceApiRateLimit(i % 2 ? session("u1") : token("u1", `t${i % 4}`), request(`198.51.100.${i % 200}`));
	const error = await rejection(enforceApiRateLimit(session("u1"), request("192.0.2.1")));
	expect(error).toMatchObject({ status: 429, code: "rate_limited" });
	expect(Number(error?.headers?.["Retry-After"])).toBeGreaterThan(0);
	await expect(enforceApiRateLimit(session("u2"), request("192.0.2.1"))).resolves.toBeUndefined();
});

it("limits a single API token within the account budget", async () => {
	for (let i = 0; i < RATE_LIMITS.apiCredential.limit; i++) await enforceApiRateLimit(token("u1", "t1"), request());
	expect(await rejection(enforceApiRateLimit(token("u1", "t1"), request()))).toMatchObject({ status: 429 });
	await expect(enforceApiRateLimit(token("u1", "t2"), request())).resolves.toBeUndefined();
});

it("limits one client IP across accounts", async () => {
	for (let i = 0; i < RATE_LIMITS.apiIp.limit; i++) await enforceApiRateLimit(session(`user${i}`), request());
	expect(await rejection(enforceApiRateLimit(session("fresh"), request()))).toMatchObject({ status: 429 });
	await expect(enforceApiRateLimit(session("fresh"), request("192.0.2.9"))).resolves.toBeUndefined();
});

it("fails closed with 503 when the limiter store is unavailable", async () => {
	const down = () => Promise.reject(new Error("down"));
	setRateLimiter({ consume: down, peek: down, reset: down });
	const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
	expect(await rejection(enforceApiRateLimit(session("u1"), request()))).toMatchObject({
		status: 503,
		code: "service_unavailable",
	});
	log.mockRestore();
	setRateLimiter(new MemoryRateLimiter());
});

it("applies a separate export budget", async () => {
	for (let i = 0; i < RATE_LIMITS.export.limit; i++) await enforceExportRateLimit("u1");
	expect(await rejection(enforceExportRateLimit("u1"))).toMatchObject({ status: 429 });
	await expect(enforceExportRateLimit("u2")).resolves.toBeUndefined();
});

it("rejects creations that would exceed the account quota", async () => {
	const db = { note: { count: vi.fn().mockResolvedValue(ACCOUNT_LIMITS.note - 2) }, folder: { count: vi.fn() } };
	await expect(enforceAccountQuota(db as never, "u1", "note", 2)).resolves.toBeUndefined();
	expect(await rejection(enforceAccountQuota(db as never, "u1", "note", 3))).toMatchObject({
		status: 409,
		code: "quota_exceeded",
	});
});
