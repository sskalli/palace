import { compare } from "bcryptjs";
import { clientRateLimitId, getClientIp } from "@/lib/client-ip";
import { consumeRateLimit, peekRateLimit, RATE_LIMITS, resetRateLimit, type RatePolicy } from "@/lib/rate-limit";
import { turnstileEnabled, verifyTurnstile } from "@/lib/turnstile";

/**
 * Codes the login form understands (exposed by Auth.js as `signIn(...).code`). They are deliberately
 * coarse: none of them reveals whether an account exists, because every counter is keyed on the
 * submitted email whether or not it is registered.
 */
export type LoginFailureCode = "credentials" | "credentials_challenge" | "challenge_required" | "rate_limited";

export class LoginRejected extends Error {
	constructor(readonly code: LoginFailureCode) {
		super(code);
	}
}

/** Compared when the email is unknown so a missing account costs the same bcrypt work (cost 12). */
export const DUMMY_PASSWORD_HASH = "$2b$12$qNLxWFYatXF4dVg8.2wos.Qc29y4XO/z9NqbGtIGAzSRIyVNOdd5u";

const LOCK_TIERS: RatePolicy[] = ["loginLockShort", "loginLockMedium", "loginLockLong"];
const ACCOUNT_POLICIES: RatePolicy[] = ["loginFailAccount", "loginLockAccountBackstop"];

/** Lockout identity: the email from one client IP, so failures elsewhere never lock the owner out. */
function lockIdentity(email: string, ipId: string): string {
	return `${email}|${ipId}`;
}

async function overLimit(policy: RatePolicy, identity: string): Promise<boolean> {
	return (await peekRateLimit(policy, identity)) >= RATE_LIMITS[policy].limit;
}

export interface LoginAttempt {
	email: string;
	password: string;
	turnstileToken?: unknown;
	headers: Headers;
}

export interface LoginUser {
	id: string;
	email: string;
	name: string | null;
	passwordHash: string;
}

/** Whether the next attempt for this IP/account must pass a Turnstile challenge. */
async function challengeRequired(ipId: string, email: string): Promise<boolean> {
	if (!turnstileEnabled()) return false;
	const [ipFailures, accountFailures] = await Promise.all([
		peekRateLimit("loginFailIp", ipId),
		peekRateLimit("loginFailAccount", email),
	]);
	return ipFailures >= RATE_LIMITS.loginFailIp.limit || accountFailures >= RATE_LIMITS.loginFailAccount.limit;
}

/**
 * Rate-limit, lock out, challenge and verify one password attempt. Resolves to the user on success and
 * throws `LoginRejected` otherwise. `findUser` is injected so this stays testable without a database.
 */
export async function guardedLogin(
	attempt: LoginAttempt,
	findUser: (email: string) => Promise<LoginUser | null>,
): Promise<Omit<LoginUser, "passwordHash">> {
	const ipId = clientRateLimitId(attempt.headers);
	const email = attempt.email;

	const ip = await consumeRateLimit("loginIp", ipId);
	if (!ip.allowed) throw new LoginRejected("rate_limited");

	// Progressive lockout of this email from this IP: once a tier's budget is spent, wait for its window.
	const pair = lockIdentity(email, ipId);
	const locked = await Promise.all([
		...LOCK_TIERS.map((policy) => overLimit(policy, pair)),
		// Without Turnstile there is no challenge to fall back on, so a high account-wide cap stops
		// guessing spread across many IPs. With Turnstile, account-wide failures only require a challenge.
		turnstileEnabled() ? false : overLimit("loginLockAccountBackstop", email),
	]);
	if (locked.some(Boolean)) throw new LoginRejected("rate_limited");

	if (await challengeRequired(ipId, email)) {
		if (!attempt.turnstileToken) throw new LoginRejected("challenge_required");
		const passed = await verifyTurnstile(attempt.turnstileToken, {
			action: "login",
			remoteIp: getClientIp(attempt.headers),
		});
		if (!passed) throw new LoginRejected("challenge_required");
	}

	const user = await findUser(email);
	// Always run bcrypt so response time does not reveal whether the email is registered.
	const valid = await compare(attempt.password, user?.passwordHash ?? DUMMY_PASSWORD_HASH);
	if (!user || !valid) {
		await Promise.all([
			consumeRateLimit("loginFailIp", ipId),
			...ACCOUNT_POLICIES.map((policy) => consumeRateLimit(policy, email)),
			...LOCK_TIERS.map((policy) => consumeRateLimit(policy, pair)),
		]);
		throw new LoginRejected((await challengeRequired(ipId, email)) ? "credentials_challenge" : "credentials");
	}

	// A successful login clears the account's failure history and this IP's lockout for it (not the IP's
	// own failure count, which also covers other emails).
	await Promise.all([
		...ACCOUNT_POLICIES.map((policy) => resetRateLimit(policy, email)),
		...LOCK_TIERS.map((policy) => resetRateLimit(policy, pair)),
	]);
	return { id: user.id, email: user.email, name: user.name };
}
