import { apiRoute, json, readJson } from "@/lib/api/handler";
import { createToken, listTokens } from "@/lib/api/tokens";
import { tokenCreateSchema } from "@/lib/validation";

/** Token management is an account setting: browser sessions only, a token cannot mint or list tokens. */
const rule = { scope: "write", sessionOnly: true } as const;

export const GET = apiRoute({ ...rule, scope: "read" }, async ({ principal }) =>
	json({ tokens: await listTokens(principal.userId) }),
);

/** Returns the secret exactly once, in `token`. */
export const POST = apiRoute(rule, async ({ request, principal }) =>
	json(await createToken(principal.userId, await readJson(request, tokenCreateSchema)), 201),
);
