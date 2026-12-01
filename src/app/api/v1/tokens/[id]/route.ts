import { apiRoute, json, parseId } from "@/lib/api/handler";
import { revokeToken } from "@/lib/api/tokens";

/** Revokes a token immediately. Session only; missing and foreign tokens both return 404. */
export const DELETE = apiRoute<{ id: string }>({ scope: "write", sessionOnly: true }, async ({ principal, params }) =>
	json(await revokeToken(principal.userId, parseId(params.id, "token ID"))),
);
