import { isIP } from "node:net";

/**
 * Forwarded-IP headers are only trustworthy when a proxy we control overwrites them. Vercel's edge
 * overwrites `x-forwarded-for` / `x-real-ip` with the connecting client, so they are trusted there by
 * default. Elsewhere (local dev, self-hosting) set TRUST_PROXY_HEADERS=true only behind a proxy that
 * does the same; otherwise every request shares the "unknown" bucket rather than letting clients pick
 * their own rate-limit identity.
 */
export function trustsProxyHeaders(): boolean {
	const configured = process.env.TRUST_PROXY_HEADERS?.trim().toLowerCase();
	if (configured === "true" || configured === "1") return true;
	if (configured === "false" || configured === "0") return false;
	return process.env.VERCEL === "1";
}

/** Strip an optional port (`1.2.3.4:5678`, `[2001:db8::1]:443`) and validate the address. */
export function parseIp(raw: string | null | undefined): string | null {
	let value = raw?.trim();
	if (!value || value.length > 64) return null;
	const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(value);
	if (bracketed) value = bracketed[1];
	else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(value)) value = value.slice(0, value.lastIndexOf(":"));
	value = value.toLowerCase();
	const mapped = /^::ffff:(\d{1,3}(\.\d{1,3}){3})$/.exec(value);
	if (mapped) value = mapped[1];
	return isIP(value) ? value : null;
}

/**
 * The client's IP, or null when it cannot be determined safely. Only the FIRST `x-forwarded-for` hop is
 * used: that is the address Vercel's edge saw. Later hops are appended by proxies and carry no identity.
 */
export function getClientIp(headers: Headers): string | null {
	if (!trustsProxyHeaders()) return null;
	const forwarded = headers.get("x-forwarded-for");
	if (forwarded) {
		const first = parseIp(forwarded.split(",")[0]);
		if (first) return first;
	}
	return parseIp(headers.get("x-real-ip"));
}

/**
 * The identity used for per-IP rate limits. IPv6 clients usually control a whole /64, so they are
 * bucketed by prefix; an undeterminable address shares one conservative bucket.
 */
export function clientRateLimitId(headers: Headers): string {
	const ip = getClientIp(headers);
	if (!ip) return "ip:unknown";
	if (isIP(ip) === 6) return `ip6:${expandIpv6(ip).slice(0, 4).join(":")}::/64`;
	return `ip4:${ip}`;
}

function expandIpv6(ip: string): string[] {
	const [head, tail = ""] = ip.split("::");
	const left = head ? head.split(":") : [];
	const right = ip.includes("::") && tail ? tail.split(":") : [];
	// An embedded IPv4 tail (e.g. ::1.2.3.4) occupies two groups; only the /64 prefix matters here.
	const missing = 8 - left.length - right.length;
	const groups = ip.includes("::") ? [...left, ...Array(Math.max(0, missing)).fill("0"), ...right] : left;
	return groups.map((group) => (group.includes(".") ? group : group.padStart(4, "0")));
}
