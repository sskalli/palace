import { auth } from "@/auth";
import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { issueFormToken } from "@/lib/form-token";

export default async function LoginPage() {
	const session = await auth();
	if (session?.user?.id) redirect("/");
	// Signed render time: registration rejects forms submitted faster than a person could fill them in.
	return <AuthForm formToken={issueFormToken()} />;
}
