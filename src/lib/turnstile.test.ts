import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setTurnstileFetch, TURNSTILE_VERIFY_URL, turnstileEnabled, verifyTurnstile } from "./turnstile";

const fetchMock = vi.fn();
beforeEach(() => {
	vi.stubEnv("TURNSTILE_SECRET_KEY", "secret");
	vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "site-key");
	fetchMock.mockReset();
	setTurnstileFetch(fetchMock);
});
afterEach(() => {
	vi.unstubAllEnvs();
	setTurnstileFetch(null);
});

it("skips verification gracefully unless both keys are configured", async () => {
	expect(turnstileEnabled()).toBe(true);
	vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "");
	expect(turnstileEnabled()).toBe(false);
	expect(await verifyTurnstile(undefined, { action: "register" })).toBe(true);
	vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "site-key");
	vi.stubEnv("TURNSTILE_SECRET_KEY", "");
	expect(turnstileEnabled()).toBe(false);
	expect(fetchMock).not.toHaveBeenCalled();
});

it("posts the secret, token and client IP to Cloudflare", async () => {
	fetchMock.mockResolvedValue(Response.json({ success: true, action: "register" }));
	expect(await verifyTurnstile("token", { action: "register", remoteIp: "203.0.113.7" })).toBe(true);
	const [url, init] = fetchMock.mock.calls[0];
	expect(url).toBe(TURNSTILE_VERIFY_URL);
	expect(init.method).toBe("POST");
	expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({
		secret: "secret",
		response: "token",
		remoteip: "203.0.113.7",
	});
});

it("rejects missing tokens without calling Cloudflare", async () => {
	expect(await verifyTurnstile(undefined, { action: "register" })).toBe(false);
	expect(await verifyTurnstile("x".repeat(2049), { action: "register" })).toBe(false);
	expect(fetchMock).not.toHaveBeenCalled();
});

it("rejects failed challenges and tokens minted for another action", async () => {
	fetchMock.mockResolvedValueOnce(Response.json({ success: false, "error-codes": ["invalid-input-response"] }));
	expect(await verifyTurnstile("token", { action: "register" })).toBe(false);
	fetchMock.mockResolvedValueOnce(Response.json({ success: true, action: "login" }));
	expect(await verifyTurnstile("token", { action: "register" })).toBe(false);
});

it("fails closed when Cloudflare cannot be reached", async () => {
	const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
	fetchMock.mockRejectedValueOnce(new Error("network"));
	expect(await verifyTurnstile("token", { action: "login" })).toBe(false);
	fetchMock.mockResolvedValueOnce(new Response("oops", { status: 500 }));
	expect(await verifyTurnstile("token", { action: "login" })).toBe(false);
	log.mockRestore();
});
