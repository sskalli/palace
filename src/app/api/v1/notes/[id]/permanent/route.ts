import { apiRoute, json, parseId } from "@/lib/api/handler";
import { deleteNotePermanently } from "@/lib/services/notes";

/** Irreversible: browser sessions only, so a leaked or over-trusted token can never destroy data. */
export const DELETE = apiRoute<{ id: string }>({ scope: "write", sessionOnly: true }, async ({ principal, params }) =>
	json(await deleteNotePermanently(principal.userId, parseId(params.id, "note ID"))),
);
