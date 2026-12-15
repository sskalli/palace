import { apiRoute, json, parseId, readJson } from "@/lib/api/handler";
import { deleteShare, updateSharePermission } from "@/lib/services/shares";
import { shareUpdateSchema } from "@/lib/validation";

type Params = { id: string };
const rule = { scope: "write", sessionOnly: true } as const;

/** Changes a share's permission. Owner only; anyone else gets 404. */
export const PATCH = apiRoute<Params>(rule, async ({ request, principal, params }) => {
	const id = parseId(params.id, "share ID");
	const { permission } = await readJson(request, shareUpdateSchema);
	return json(await updateSharePermission(principal.userId, id, permission));
});

/** Revokes a share (owner) or removes it from the caller's "Shared" section (recipient). */
export const DELETE = apiRoute<Params>(rule, async ({ principal, params }) =>
	json(await deleteShare(principal.userId, parseId(params.id, "share ID"))),
);
