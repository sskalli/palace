import { createHash } from "node:crypto";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
let fetchImpl: Fetch | null = null;

/** Test hook: replace the network call. */
export function setBreachFetch(next: Fetch | null): void {
	fetchImpl = next;
}

const RANGE_URL = "https://api.pwnedpasswords.com/range/";
const TIMEOUT_MS = 2500;

/**
 * Whether the password appears in the Have I Been Pwned breach corpus. Uses the k-anonymity range API:
 * only the first 5 hex characters of the password's SHA-1 leave the server, and `Add-Padding` hides the
 * response size. Fails open (returns false) if the service is unreachable, so sign-up never depends on it.
 * Set PASSWORD_BREACH_CHECK=off to disable (e.g. offline development).
 */
export async function isBreachedPassword(password: string): Promise<boolean> {
	if (process.env.PASSWORD_BREACH_CHECK?.trim().toLowerCase() === "off") return false;
	const digest = createHash("sha1").update(password, "utf8").digest("hex").toUpperCase();
	const prefix = digest.slice(0, 5);
	const suffix = digest.slice(5);
	try {
		const response = await (fetchImpl ?? fetch)(`${RANGE_URL}${prefix}`, {
			headers: { "Add-Padding": "true", "User-Agent": "palace-notes" },
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		for (const line of (await response.text()).split("\n")) {
			const [candidate, count] = line.trim().split(":");
			// Padding entries have a count of 0.
			if (candidate === suffix) return Number(count) > 0;
		}
		return false;
	} catch (error) {
		console.warn("Breached-password check skipped", error instanceof Error ? error.message : error);
		return false;
	}
}
