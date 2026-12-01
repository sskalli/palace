import NextAuth, { CredentialsSignin } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { z } from "zod";
import { guardedLogin, LoginRejected, type LoginFailureCode } from "@/lib/login-guard";
import { prisma } from "@/lib/prisma";

const credentialsSchema = z.object({
	email: z
		.string()
		.trim()
		.email()
		.max(254)
		.transform((value) => value.toLowerCase()),
	password: z
		.string()
		.min(1)
		.max(72)
		.refine((value) => Buffer.byteLength(value, "utf8") <= 72),
});

/** Auth.js puts `code` in the sign-in response so the form can react (e.g. show a challenge). */
class LoginError extends CredentialsSignin {
	constructor(code: LoginFailureCode) {
		super(code);
		this.code = code;
	}
}

export const { handlers, auth, signIn, signOut } = NextAuth({
	session: { strategy: "jwt" },
	pages: { signIn: "/login" },
	providers: [
		Credentials({
			credentials: {
				email: { label: "Email", type: "email" },
				password: { label: "Password", type: "password" },
				turnstileToken: {},
			},
			async authorize(credentials, request) {
				const parsed = credentialsSchema.safeParse(credentials);
				if (!parsed.success) throw new LoginError("credentials");
				try {
					return await guardedLogin(
						{ ...parsed.data, turnstileToken: credentials.turnstileToken, headers: request.headers },
						(email) =>
							prisma.user.findUnique({
								where: { email },
								select: { id: true, email: true, name: true, passwordHash: true },
							}),
					);
				} catch (error) {
					if (error instanceof LoginRejected) throw new LoginError(error.code);
					throw error;
				}
			},
		}),
	],
	callbacks: {
		jwt({ token, user }) {
			if (user?.id) token.sub = user.id;
			return token;
		},
		session({ session, token }) {
			if (session.user && token.sub) session.user.id = token.sub;
			return session;
		},
	},
});
