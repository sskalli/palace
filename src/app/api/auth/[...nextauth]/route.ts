import { NextRequest } from "next/server";
import { handlers } from "@/auth";
import { BodyLimitError, readBoundedText } from "@/lib/bounded-body";

/** Auth.js form posts (sign-in, sign-out, CSRF) are tiny; bound them before Auth.js buffers the body. */
const AUTH_BODY_LIMIT = 16 * 1024;

export const { GET } = handlers;

export async function POST(request: NextRequest) {
	let body: string;
	try {
		body = await readBoundedText(request, AUTH_BODY_LIMIT);
	} catch (error) {
		const tooLarge = error instanceof BodyLimitError;
		return Response.json(
			{ error: tooLarge ? "Request body is too large." : "Malformed request body." },
			{ status: tooLarge ? 413 : 400, headers: { "Cache-Control": "no-store" } },
		);
	}
	return handlers.POST(new NextRequest(request.url, { method: "POST", headers: request.headers, body }));
}
