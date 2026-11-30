import { afterEach, describe, expect, it, vi } from "vitest";
import { clientRateLimitId, getClientIp, parseIp, trustsProxyHeaders } from "./client-ip";

afterEach(() => vi.unstubAllEnvs());

describe("client IP extraction", () => {
	it("trusts forwarding headers on Vercel and when explicitly enabled only", () => {
		vi.stubEnv("VERCEL", "");
		vi.stubEnv("TRUST_PROXY_HEADERS", "");
		expect(trustsProxyHeaders()).toBe(false);
		vi.stubEnv("VERCEL", "1");
		expect(trustsProxyHeaders()).toBe(true);
		vi.stubEnv("TRUST_PROXY_HEADERS", "false");
		expect(trustsProxyHeaders()).toBe(false);
		vi.stubEnv("VERCEL", "");
		vi.stubEnv("TRUST_PROXY_HEADERS", "true");
		expect(trustsProxyHeaders()).toBe(true);
	});

	it("ignores spoofable headers when no trusted proxy is configured", () => {
		vi.stubEnv("VERCEL", "");
		vi.stubEnv("TRUST_PROXY_HEADERS", "");
		const headers = new Headers({ "x-forwarded-for": "1.2.3.4", "x-real-ip": "5.6.7.8" });
		expect(getClientIp(headers)).toBeNull();
		expect(clientRateLimitId(headers)).toBe("ip:unknown");
	});

	it("uses the first x-forwarded-for hop, then x-real-ip", () => {
		vi.stubEnv("VERCEL", "1");
		expect(getClientIp(new Headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1", "x-real-ip": "1.1.1.1" }))).toBe(
			"203.0.113.7",
		);
		expect(getClientIp(new Headers({ "x-forwarded-for": "garbage", "x-real-ip": "198.51.100.2" }))).toBe(
			"198.51.100.2",
		);
		expect(getClientIp(new Headers())).toBeNull();
	});

	it("normalizes ports, brackets and IPv4-mapped addresses and rejects junk", () => {
		expect(parseIp("203.0.113.7:4711")).toBe("203.0.113.7");
		expect(parseIp("[2001:DB8::1]:443")).toBe("2001:db8::1");
		expect(parseIp("::ffff:203.0.113.7")).toBe("203.0.113.7");
		expect(parseIp("not-an-ip")).toBeNull();
		expect(parseIp("1.2.3.4; DROP TABLE")).toBeNull();
		expect(parseIp("")).toBeNull();
	});

	it("buckets IPv6 clients by /64 so address rotation does not evade limits", () => {
		vi.stubEnv("VERCEL", "1");
		const a = clientRateLimitId(new Headers({ "x-forwarded-for": "2001:db8:1:2:aaaa::1" }));
		const b = clientRateLimitId(new Headers({ "x-forwarded-for": "2001:db8:1:2:bbbb:cccc:dddd:eeee" }));
		const other = clientRateLimitId(new Headers({ "x-forwarded-for": "2001:db8:1:3::1" }));
		expect(a).toBe("ip6:2001:0db8:0001:0002::/64");
		expect(b).toBe(a);
		expect(other).not.toBe(a);
		expect(clientRateLimitId(new Headers({ "x-forwarded-for": "203.0.113.7" }))).toBe("ip4:203.0.113.7");
	});
});
