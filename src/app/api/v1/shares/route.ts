import { apiRoute, json, parseQuery, readJson } from "@/lib/api/handler";
import { createShare, listShares } from "@/lib/services/shares";
import { shareCreateSchema, shareListQuerySchema } from "@/lib/validation";

/** Sharing is a web-app feature: browser sessions only, tokens and MCP can neither see nor manage shares. */
const rule = { scope: "write", sessionOnly: true } as const;

/** Who the caller's note (`?noteId=`) or folder (`?folderId=`) is shared with. */
export const GET = apiRoute({ ...rule, scope: "read" }, async ({ request, principal }) =>
	json(await listShares(principal.userId, parseQuery(request, shareListQuerySchema))),
);

/** Shares with the account registered under `email`; `201` when created, `200` when the permission was updated. */
export const POST = apiRoute(rule, async ({ request, principal }) => {
	const { share, created } = await createShare(principal.userId, await readJson(request, shareCreateSchema));
	return json({ share }, created ? 201 : 200);
});
