import { apiRoute, json } from "@/lib/api/handler";
import { listSharedWithMe } from "@/lib/services/shares";

/** Notes and folders other people have shared with the caller. Browser sessions only. */
export const GET = apiRoute({ scope: "read", sessionOnly: true }, async ({ principal }) =>
	json(await listSharedWithMe(principal.userId)),
);
