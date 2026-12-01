/** Cloudflare Turnstile serves its script and challenge iframe from this origin. */
const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";

/**
 * Per-request Content-Security-Policy for HTML pages (set by `src/proxy.ts`).
 * Scripts need the request's nonce; `'strict-dynamic'` lets those scripts load Next's chunks and Turnstile.
 * Styles stay `'unsafe-inline'`: React `style` attributes and CodeMirror's injected `<style>` tags need it,
 * and inline styles cannot execute code.
 * Images allow any https source so Markdown notes can embed external images.
 */
export function contentSecurityPolicy(nonce: string, isDev: boolean): string {
	const directives = [
		"default-src 'self'",
		`script-src 'self' 'nonce-${nonce}' 'strict-dynamic' ${TURNSTILE_ORIGIN}${isDev ? " 'unsafe-eval'" : ""}`,
		"style-src 'self' 'unsafe-inline'",
		"img-src 'self' data: blob: https:",
		"font-src 'self'",
		`connect-src 'self' ${TURNSTILE_ORIGIN}`,
		`frame-src ${TURNSTILE_ORIGIN}`,
		"object-src 'none'",
		"base-uri 'self'",
		"form-action 'self'",
		"frame-ancestors 'none'",
		...(isDev ? [] : ["upgrade-insecure-requests"]),
	];
	return directives.join("; ");
}

/** Static headers for every response, pages and API alike (see `next.config.ts`). */
export function staticSecurityHeaders(isProduction: boolean): Array<{ key: string; value: string }> {
	return [
		// Legacy clickjacking defence alongside CSP `frame-ancestors 'none'`.
		{ key: "X-Frame-Options", value: "DENY" },
		{ key: "X-Content-Type-Options", value: "nosniff" },
		// Notes are private: never leak note URLs to the sites their links point to.
		{ key: "Referrer-Policy", value: "same-origin" },
		{ key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
		{ key: "Cross-Origin-Opener-Policy", value: "same-origin" },
		...(isProduction ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }] : []),
	];
}
