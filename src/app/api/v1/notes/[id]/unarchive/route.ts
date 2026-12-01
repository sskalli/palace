import { apiRoute, json, parseId } from "@/lib/api/handler";
import { setNoteArchived } from "@/lib/services/notes";

export const POST = apiRoute<{ id: string }>({ scope: "write" }, async ({ principal, params }) =>
	json(await setNoteArchived(principal.userId, parseId(params.id, "note ID"), false)),
);
