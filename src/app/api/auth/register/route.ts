import { hash } from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { jsonError, readJsonBody } from "@/lib/http";
import { clientRateLimitId, getClientIp } from "@/lib/client-ip";
import { checkFormToken, issueFormToken } from "@/lib/form-token";
import { PASSWORD_MIN_LENGTH, passwordPolicyError } from "@/lib/password-policy";
import { isBreachedPassword } from "@/lib/breached-password";
import { assertSameOrigin } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/errors";
import { enforceRateLimit } from "@/lib/rate-limit";
import { verifyTurnstile } from "@/lib/turnstile";
import { registrationSchema } from "@/lib/validation";

/** Registration forms are a few hundred bytes; anything near this is not a person typing. */
const REGISTRATION_BODY_LIMIT = 8 * 1024;

/**
 * Identical for a new account, an existing email and a honeypot hit, so the response never reveals
 * whether an email is registered. The client then signs in with the submitted password.
 */
function accepted() {
	return Response.json({ ok: true }, { status: 202, headers: { "Cache-Control": "no-store" } });
}

/** Rejections that come with a fresh form token so the user can simply resubmit. */
function retry(message: string, code: string) {
	return Response.json(
		{ error: message, code, formToken: issueFormToken() },
		{ status: 400, headers: { "Cache-Control": "no-store" } },
	);
}

export async function POST(request: Request) {
	// A cross-site page must not be able to register accounts through a visitor's browser.
	try {
		assertSameOrigin(request);
	} catch (error) {
		if (error instanceof ApiError) return jsonError("Cross-site requests are not allowed.", 403);
		throw error;
	}

	// Limit before reading the body or hashing anything.
	const ipId = clientRateLimitId(request.headers);
	const limited = (await enforceRateLimit("registerIp", ipId)) ?? (await enforceRateLimit("registerIpDaily", ipId));
	if (limited) return limited;

	const parsed = await readJsonBody(request, registrationSchema, REGISTRATION_BODY_LIMIT);
	if (!parsed.ok)
		return parsed.status === 413
			? jsonError("Request body is too large.", 413)
			: jsonError(`Enter a valid email and a password of at least ${PASSWORD_MIN_LENGTH} characters.`, 400);
	const data = parsed.data;

	if (data.website) return accepted();

	const form = checkFormToken(data.formToken);
	if (form === "too_fast") return retry("Please take a moment and submit the form again.", "FORM_TOO_FAST");
	if (form !== "ok") return retry("This form has expired. Please submit it again.", "FORM_EXPIRED");

	if (!(await verifyTurnstile(data.turnstileToken, { action: "register", remoteIp: getClientIp(request.headers) })))
		return retry("Please complete the security check and try again.", "CHALLENGE_FAILED");

	const weak = passwordPolicyError(data.password, data.email);
	if (weak) return jsonError(weak, 400);
	if (await isBreachedPassword(data.password))
		return jsonError("This password has appeared in a known data breach. Choose a different one.", 400);

	try {
		// Hash before touching the database so new and existing emails take the same time.
		const passwordHash = await hash(data.password, 12);
		await prisma.user.create({
			data: { email: data.email, name: data.name || null, passwordHash },
			select: { id: true },
		});
		return accepted();
	} catch (error) {
		if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") return accepted();
		console.error("Account registration failed", error instanceof Error ? error.message : error);
		return jsonError("Account creation failed. Please try again.", 500);
	}
}
