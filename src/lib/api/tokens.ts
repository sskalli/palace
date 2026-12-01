import { createHash, randomBytes } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { conflict, notFound } from "@/lib/api/errors";
import type { BearerAuthenticator, Principal } from "@/lib/api/principal";
import { TOKEN_SCOPES, type TokenCreateInput, type TokenScope } from "@/lib/validation";

/** Recognisable prefix so leaked tokens can be found by secret scanners. */
export const PAT_PREFIX = "palace_pat_";
const PAT_PATTERN = /^palace_pat_[A-Za-z0-9_-]{43}$/;
/** Active (unrevoked, unexpired) tokens a single account may hold. */
export const MAX_ACTIVE_TOKENS = 20;
/** Expired rows stay listed (as expired) this long; revoked rows are hidden but kept for the same period. */
const RETAIN_INACTIVE_MS = 30 * 86_400_000;
/** `lastUsedAt` is refreshed at most this often, so authenticated reads do not each cause a write. */
const LAST_USED_RESOLUTION_MS = 60_000;

export function hashToken(token: string): string {
	return createHash("sha256").update(token, "utf8").digest("hex");
}

/** A new token: 32 random bytes (256 bits), base64url-encoded behind the prefix. */
export function generateToken() {
	const token = `${PAT_PREFIX}${randomBytes(32).toString("base64url")}`;
	return { token, tokenHash: hashToken(token), displayHint: token.slice(0, PAT_PREFIX.length + 4) };
}

export function looksLikePersonalAccessToken(value: string): boolean {
	return PAT_PATTERN.test(value);
}

function knownScopes(scopes: string[]): Set<TokenScope> {
	return new Set(TOKEN_SCOPES.filter((scope) => scopes.includes(scope)));
}

export const personalAccessTokens: BearerAuthenticator = {
	name: "personal_access_token",
	recognizes: looksLikePersonalAccessToken,
	async authenticate(token): Promise<Principal | null> {
		const row = await prisma.apiToken.findUnique({
			where: { tokenHash: hashToken(token) },
			select: { id: true, userId: true, scopes: true, expiresAt: true, revokedAt: true, lastUsedAt: true },
		});
		const now = new Date();
		if (!row || row.revokedAt || (row.expiresAt && row.expiresAt <= now)) return null;
		if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > LAST_USED_RESOLUTION_MS) {
			await prisma.apiToken
				.updateMany({ where: { id: row.id, revokedAt: null }, data: { lastUsedAt: now } })
				.catch((error: unknown) => console.error("Token lastUsedAt update failed", error));
		}
		return {
			userId: row.userId,
			method: "personal_access_token",
			scopes: knownScopes(row.scopes),
			credentialId: row.id,
		};
	},
};

const tokenSelect = {
	id: true,
	name: true,
	displayHint: true,
	scopes: true,
	createdAt: true,
	expiresAt: true,
	lastUsedAt: true,
	revokedAt: true,
} as const;

/** Metadata of the owner's unrevoked tokens; never includes the secret or its hash. */
export async function listTokens(userId: string) {
	return prisma.apiToken.findMany({
		where: { userId, revokedAt: null },
		select: tokenSelect,
		orderBy: [{ createdAt: "desc" }, { id: "desc" }],
		take: 100,
	});
}

/** Creates a token and returns its secret, which is never retrievable again. */
export async function createToken(userId: string, input: TokenCreateInput) {
	const { token, tokenHash, displayHint } = generateToken();
	const now = new Date();
	const created = await prisma.$transaction(async (tx) => {
		// Serialise issuance per account so concurrent requests cannot exceed the cap.
		await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
		const cutoff = new Date(now.getTime() - RETAIN_INACTIVE_MS);
		await tx.apiToken.deleteMany({
			where: { userId, OR: [{ revokedAt: { lt: cutoff } }, { expiresAt: { lt: cutoff } }] },
		});
		const active = await tx.apiToken.count({
			where: { userId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
		});
		if (active >= MAX_ACTIVE_TOKENS) {
			throw conflict(`Revoke an existing token before creating another (maximum ${MAX_ACTIVE_TOKENS}).`);
		}
		return tx.apiToken.create({
			data: {
				userId,
				name: input.name,
				tokenHash,
				displayHint,
				scopes: input.scopes,
				expiresAt:
					input.expiresInDays === null ? null : new Date(now.getTime() + input.expiresInDays * 86_400_000),
			},
			select: tokenSelect,
		});
	});
	return { ...created, token };
}

/** Revokes one of the user's tokens immediately. Missing and foreign tokens are indistinguishable (404). */
export async function revokeToken(userId: string, id: string) {
	const existing = await prisma.apiToken.findFirst({ where: { id, userId }, select: tokenSelect });
	if (!existing) throw notFound("Token not found.");
	if (existing.revokedAt) return existing;
	return prisma.apiToken.update({ where: { id }, data: { revokedAt: new Date() }, select: tokenSelect });
}
