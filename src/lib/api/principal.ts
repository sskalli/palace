import type { TokenScope } from "@/lib/validation";

/** How the caller proved who they are. Add `"oauth"` here when an OAuth 2.1 provider is plugged in. */
export type AuthMethod = "session" | "personal_access_token";

/** The authenticated caller of an API request or MCP tool call. Every service call is scoped by `userId`. */
export interface Principal {
	userId: string;
	method: AuthMethod;
	scopes: ReadonlySet<TokenScope>;
	/** Credential identifier (token row id) for audit/rate limiting; absent for browser sessions. */
	credentialId?: string;
}

export function hasScope(principal: Principal, scope: TokenScope): boolean {
	return principal.scopes.has(scope);
}

/**
 * Validates one family of bearer credentials. The resolver asks each registered authenticator, in order,
 * whether it recognises the token's format and lets the first match decide; an OAuth 2.1 access-token
 * verifier can be added to the list without touching route handlers or MCP tools.
 */
export interface BearerAuthenticator {
	readonly name: string;
	/** Cheap, offline format check (e.g. a prefix). Must not touch the database. */
	recognizes(token: string): boolean;
	/** Returns null for unknown, expired or revoked credentials. Throws only on infrastructure failure. */
	authenticate(token: string): Promise<Principal | null>;
}
