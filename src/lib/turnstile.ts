export const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export type TurnstileAction = "login" | "register";

/**
 * Active only when BOTH keys are set: the widget needs the site key and verification needs the secret.
 * With just one, requiring a challenge the form cannot render would lock everyone out, so it is skipped.
 */
export function turnstileEnabled(): boolean {
	return Boolean(process.env.TURNSTILE_SECRET_KEY?.trim() && process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim());
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

let fetchImpl: Fetch | null = null;

/** Tests replace the network call; pass null to restore the global fetch. */
export function setTurnstileFetch(next: Fetch | null): void {
	fetchImpl = next;
}

/**
 * Verify a Turnstile token with Cloudflare. Returns true when Turnstile is not configured. Fails closed
 * on network/timeout errors: a challenge we cannot verify is treated as failed.
 */
export async function verifyTurnstile(
	token: unknown,
	options: { action: TurnstileAction; remoteIp?: string | null },
): Promise<boolean> {
	if (!turnstileEnabled()) return true;
	const secret = process.env.TURNSTILE_SECRET_KEY!.trim();
	// Cloudflare tokens are at most 2048 characters.
	if (typeof token !== "string" || !token || token.length > 2048) return false;
	const body = new URLSearchParams({ secret, response: token });
	if (options.remoteIp) body.set("remoteip", options.remoteIp);
	try {
		const response = await (fetchImpl ?? fetch)(TURNSTILE_VERIFY_URL, {
			method: "POST",
			body,
			signal: AbortSignal.timeout(5000),
		});
		if (!response.ok) {
			console.error("Turnstile verification failed", response.status);
			return false;
		}
		const result = (await response.json()) as { success?: unknown; action?: unknown };
		// A token minted for another form (e.g. login) must not unlock registration.
		return result.success === true && (result.action === undefined || result.action === options.action);
	} catch (error) {
		console.error("Turnstile verification unavailable", error instanceof Error ? error.message : error);
		return false;
	}
}
