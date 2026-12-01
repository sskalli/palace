"use client";

import { signIn } from "next-auth/react";
import { useRouter } from "next/navigation";
import { useState, type SubmitEventHandler } from "react";
import { errorText } from "@/lib/api-client";
import { PASSWORD_MIN_LENGTH } from "@/lib/password-policy";
import { TURNSTILE_SITE_KEY, TurnstileWidget } from "@/components/turnstile-widget";

const LOGIN_MESSAGES: Record<string, string> = {
	challenge_required: "Please complete the security check, then sign in again.",
	credentials_challenge: "Email or password is incorrect. Complete the security check to try again.",
	rate_limited: "Too many sign-in attempts. Please wait a while and try again.",
};

async function register(body: Record<string, unknown>): Promise<{ error?: string; formToken?: string }> {
	const response = await fetch("/api/auth/register", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
	const payload: unknown = await response.json().catch(() => null);
	const record = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : {};
	return {
		error: response.ok
			? undefined
			: typeof record.error === "string"
				? record.error
				: "Your account could not be created.",
		formToken: typeof record.formToken === "string" ? record.formToken : undefined,
	};
}

export function AuthForm({ formToken: initialFormToken }: { formToken: string }) {
	const router = useRouter();
	const [registering, setRegistering] = useState(false);
	const [email, setEmail] = useState("");
	const [name, setName] = useState("");
	const [password, setPassword] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const [website, setWebsite] = useState("");
	const [formToken, setFormToken] = useState(initialFormToken);
	const [loginChallenge, setLoginChallenge] = useState(false);
	const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
	const [challengeKey, setChallengeKey] = useState(0);
	const challengeVisible = Boolean(TURNSTILE_SITE_KEY) && (registering || loginChallenge);

	/** Turnstile tokens are single use: drop the current one and render a fresh widget. */
	const resetChallenge = () => {
		setTurnstileToken(null);
		setChallengeKey((key) => key + 1);
	};

	const submit: SubmitEventHandler<HTMLFormElement> = async (event) => {
		event.preventDefault();
		setBusy(true);
		setError("");
		const token = turnstileToken;
		if (token) resetChallenge();
		try {
			if (registering) {
				const result = await register({
					email,
					name,
					password,
					website,
					formToken,
					...(token ? { turnstileToken: token } : {}),
				});
				if (result.formToken) setFormToken(result.formToken);
				if (result.error) throw new Error(result.error);
				// The server answers the same way for new and existing emails; signing in tells them apart.
				const login = await signIn("credentials", { email, password, redirect: false });
				if (login?.error)
					throw new Error(
						"We couldn't sign you in. If you already have an account with this email, sign in with its password.",
					);
				router.push("/");
				return;
			}

			const result = await signIn("credentials", {
				email,
				password,
				...(token ? { turnstileToken: token } : {}),
				redirect: false,
			});
			if (result?.error) {
				const code = result.code ?? "credentials";
				if (code === "challenge_required" || code === "credentials_challenge") setLoginChallenge(true);
				throw new Error(LOGIN_MESSAGES[code] ?? "Email or password is incorrect.");
			}
			router.push("/");
		} catch (cause) {
			setError(errorText(cause, "Please try again."));
		} finally {
			setBusy(false);
		}
	};

	return (
		<main className="auth-page">
			<section className="auth-art">
				<div className="brand">
					<span className="brand-mark" aria-hidden="true">
						🧠
					</span>
					<span className="brand-name">palace</span>
				</div>
				<div className="auth-quote">
					<blockquote>A quieter place for everything on your mind.</blockquote>
					<p>Capture a thought now. Find it again when you need it. Your notes, always yours.</p>
				</div>
				<div className="auth-footnote">A personal Markdown workspace</div>
			</section>
			<section className="auth-form-wrap">
				<form className="auth-form" onSubmit={submit}>
					<div className="eyebrow">{registering ? "Your own little corner" : "Welcome back"}</div>
					<h1>{registering ? "Create your Palace" : "Sign in to Palace"}</h1>
					<p>
						{registering
							? "Set up your personal space for notes."
							: "Pick up your thoughts right where you left them."}
					</p>
					{registering && (
						<div className="field">
							<label htmlFor="name">
								Name <span className="muted-text">— optional</span>
							</label>
							<input
								id="name"
								autoComplete="name"
								value={name}
								onChange={(event) => setName(event.target.value)}
								maxLength={80}
							/>
						</div>
					)}
					<div className="field">
						<label htmlFor="email">Email address</label>
						<input
							id="email"
							type="email"
							autoComplete="email"
							required
							value={email}
							onChange={(event) => setEmail(event.target.value)}
						/>
					</div>
					<div className="field">
						<label htmlFor="password">Password</label>
						<input
							id="password"
							type="password"
							autoComplete={registering ? "new-password" : "current-password"}
							required
							minLength={registering ? PASSWORD_MIN_LENGTH : 1}
							maxLength={72}
							value={password}
							onChange={(event) => setPassword(event.target.value)}
						/>
					</div>
					{/* Honeypot: off-screen and skipped by keyboard and assistive technology. */}
					<div className="auth-honeypot" aria-hidden="true">
						<label htmlFor="website">Website</label>
						<input
							id="website"
							name="website"
							tabIndex={-1}
							autoComplete="off"
							value={website}
							onChange={(event) => setWebsite(event.target.value)}
						/>
					</div>
					{challengeVisible && (
						<TurnstileWidget
							key={`${registering ? "register" : "login"}-${challengeKey}`}
							action={registering ? "register" : "login"}
							onToken={setTurnstileToken}
						/>
					)}
					{error && (
						<div role="alert" className="auth-error">
							{error}
						</div>
					)}
					<button
						className="primary-button auth-submit"
						type="submit"
						disabled={busy || (challengeVisible && !turnstileToken)}
					>
						{busy ? "One moment…" : registering ? "Create account" : "Sign in"}
					</button>
					<button
						className="auth-toggle"
						type="button"
						onClick={() => {
							setRegistering(!registering);
							setError("");
							setTurnstileToken(null);
						}}
					>
						{registering ? "Already have an account? Sign in" : "New to Palace? Create an account"}
					</button>
					<p className="auth-note">Your notes are private to your account on this Palace server.</p>
				</form>
			</section>
		</main>
	);
}
