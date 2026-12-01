import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { isBreachedPassword, setBreachFetch } from "./breached-password";

const sha1 = (value: string) => createHash("sha1").update(value).digest("hex").toUpperCase();

afterEach(() => {
	setBreachFetch(null);
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

it("sends only the 5-character hash prefix and matches the suffix", async () => {
	const hash = sha1("hunter2hunter2");
	const fetch = vi.fn(async () => new Response(`${hash.slice(5)}:42\r\nABCDEF0123456789ABCDEF0123456789ABC:0`));
	setBreachFetch(fetch);
	expect(await isBreachedPassword("hunter2hunter2")).toBe(true);
	expect(fetch).toHaveBeenCalledWith(
		`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`,
		expect.objectContaining({ headers: expect.objectContaining({ "Add-Padding": "true" }) }),
	);
});

it("ignores padding entries and unknown passwords", async () => {
	const hash = sha1("a fresh passphrase");
	setBreachFetch(async () => new Response(`${hash.slice(5)}:0\r\n`));
	expect(await isBreachedPassword("a fresh passphrase")).toBe(false);
	setBreachFetch(async () => new Response("0000000000000000000000000000000000A:3"));
	expect(await isBreachedPassword("a fresh passphrase")).toBe(false);
});

it("fails open when the service is unavailable", async () => {
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	setBreachFetch(async () => {
		throw new Error("network down");
	});
	expect(await isBreachedPassword("anything goes")).toBe(false);
	setBreachFetch(async () => new Response("", { status: 503 }));
	expect(await isBreachedPassword("anything goes")).toBe(false);
});

it("can be turned off", async () => {
	vi.stubEnv("PASSWORD_BREACH_CHECK", "off");
	const fetch = vi.fn();
	setBreachFetch(fetch);
	expect(await isBreachedPassword("password")).toBe(false);
	expect(fetch).not.toHaveBeenCalled();
});
