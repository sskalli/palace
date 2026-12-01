import { assertBearerAttemptsAllowed, enforceApiRateLimit, recordBearerFailure } from "@/lib/abuse-controls";
import { getAuthenticatedUserId } from "@/lib/http";
import { ApiError, forbidden } from "@/lib/api/errors";
import { hasScope, type BearerAuthenticator, type Principal } from "@/lib/api/principal";
import { personalAccessTokens } from "@/lib/api/tokens";
import { TOKEN_SCOPES, type TokenScope } from "@/lib/validation";

/**
 * Bearer credential verifiers, tried in order by token format. To add OAuth 2.1, implement
 * `BearerAuthenticator` for its access tokens and append it here; nothing else needs to change.
 */
const bearerAuthenticators: readonly BearerAuthenticator[] = [personalAccessTokens];

const BEARER_PATTERN = /^Bearer[ ]+([A-Za-z0-9._~+/-]+=*)[ ]*$/i;
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function unauthorized(message: string, error?: "invalid_request" | "invalid_token"): ApiError {
	const challenge = `Bearer realm="palace"${error ? `, error="${error}"` : ""}`;
	return new ApiError(401, "unauthorized", message, undefined, { "WWW-Authenticate": challenge });
}

export function insufficientScope(scope: TokenScope): ApiError {
	return new ApiError(403, "insufficient_scope", `This token needs the "${scope}" scope.`, undefined, {
		"WWW-Authenticate": `Bearer realm="palace", error="insufficient_scope", scope="${scope}"`,
	});
}

/**
 * Resolves the caller. A request with an `Authorization` header is authenticated by that header alone:
 * an invalid bearer credential is rejected and never falls back to the cookie session. Without the header,
 * the next-auth session cookie is used (unless `allowSession` is false, e.g. for MCP).
 */
export async function authenticate(request: Request, { allowSession = true } = {}): Promise<Principal> {
	const header = request.headers.get("authorization");
	if (header !== null) {
		await assertBearerAttemptsAllowed(request);
		const token = BEARER_PATTERN.exec(header)?.[1];
		if (!token) {
			await recordBearerFailure(request);
			throw unauthorized('Send credentials as "Authorization: Bearer <token>".', "invalid_request");
		}
		const authenticator = bearerAuthenticators.find((candidate) => candidate.recognizes(token));
		const principal = authenticator ? await authenticator.authenticate(token) : null;
		if (!principal) {
			await recordBearerFailure(request);
			throw unauthorized("The access token is invalid, expired or revoked.", "invalid_token");
		}
		return principal;
	}
	if (!allowSession) throw unauthorized("A bearer token is required.");
	const userId = await getAuthenticatedUserId();
	if (!userId) throw unauthorized("Sign in or send a bearer token.");
	return { userId, method: "session", scopes: new Set(TOKEN_SCOPES) };
}

function originOf(value: string | null | undefined): string | null {
	if (!value) return null;
	try {
		return new URL(value).origin;
	} catch {
		return null;
	}
}

/**
 * CSRF defence for cookie-authenticated mutations. Browsers always attach `Sec-Fetch-Site` (modern) or
 * `Origin` (older) to non-GET fetches; cross-site pages cannot forge either. Bearer requests skip this
 * because they never carry ambient credentials.
 */
export function assertSameOrigin(request: Request): void {
	if (SAFE_METHODS.has(request.method)) return;
	const fetchSite = request.headers.get("sec-fetch-site");
	if (fetchSite !== null) {
		if (fetchSite === "same-origin") return;
		throw forbidden("Cross-site requests are not allowed.");
	}
	const origin = originOf(request.headers.get("origin"));
	if (!origin) throw forbidden("A same-origin request is required.");
	const host = (request.headers.get("x-forwarded-host") ?? request.headers.get("host"))?.split(",")[0].trim() ?? null;
	const allowed =
		origin === originOf(process.env.AUTH_URL) ||
		origin === originOf(request.url) ||
		(host !== null && new URL(origin).host === host);
	if (!allowed) throw forbidden("Cross-site requests are not allowed.");
}

export interface AccessRule {
	/** Token scope required. Browser sessions hold every scope. */
	scope: TokenScope;
	/** Reject delegated credentials (tokens, future OAuth) — for destructive or account-level operations. */
	sessionOnly?: boolean;
	/** Accept the session cookie at all. MCP sets this to false. */
	allowSession?: boolean;
}

/** The single authorization gate shared by every REST handler and the MCP endpoint. */
export async function authorize(request: Request, rule: AccessRule): Promise<Principal> {
	const principal = await authenticate(request, { allowSession: rule.allowSession ?? true });
	if (principal.method === "session") assertSameOrigin(request);
	if (rule.sessionOnly && principal.method !== "session") {
		throw forbidden("This operation is only available from the Palace web app, not with API tokens.");
	}
	if (!hasScope(principal, rule.scope)) throw insufficientScope(rule.scope);

	// Every REST route and the MCP endpoint pass through here: per-account, per-token and per-IP budgets
	// (Postgres-backed, see src/lib/rate-limit.ts). Throws 429 with Retry-After, or 503 if unavailable.
	await enforceApiRateLimit(principal, request);

	return principal;
}
