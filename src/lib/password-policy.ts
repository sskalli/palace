export const PASSWORD_MIN_LENGTH = 10;
/** bcrypt ignores everything after 72 bytes, so longer passwords would silently be truncated. */
export const PASSWORD_MAX_BYTES = 72;

// Common passwords rejected offline; registration also checks the full breach corpus (breached-password.ts).
const COMMON_PASSWORDS = new Set([
	"12345678",
	"123456789",
	"1234567890",
	"0123456789",
	"87654321",
	"11111111",
	"00000000",
	"12341234",
	"11223344",
	"password",
	"password1",
	"password12",
	"password123",
	"passw0rd",
	"p@ssw0rd",
	"p@ssword",
	"qwertyui",
	"qwerty123",
	"qwertyuiop",
	"1q2w3e4r",
	"1q2w3e4r5t",
	"asdfghjk",
	"asdfghjkl",
	"zxcvbnm1",
	"iloveyou",
	"iloveyou1",
	"sunshine",
	"princess",
	"football",
	"baseball",
	"superman",
	"starwars",
	"whatever",
	"trustno1",
	"welcome1",
	"welcome123",
	"letmein1",
	"abcd1234",
	"abc12345",
	"aa123456",
	"admin123",
	"changeme",
	"computer",
	"internet",
	"michelle",
	"jennifer",
	"1qaz2wsx",
	"palace123",
	"palacenotes",
]);

/** Returns a user-facing reason the password is not acceptable, or null when it is. */
export function passwordPolicyError(password: string, email?: string): string | null {
	if (password.length < PASSWORD_MIN_LENGTH) return `Use a password of at least ${PASSWORD_MIN_LENGTH} characters.`;
	if (Buffer.byteLength(password, "utf8") > PASSWORD_MAX_BYTES)
		return `Use a password of at most ${PASSWORD_MAX_BYTES} bytes.`;
	const lowered = password.toLowerCase();
	if (new Set(lowered).size < 4) return "Use a password with more varied characters.";
	if (COMMON_PASSWORDS.has(lowered)) return "This password is too common. Choose a less predictable one.";
	if (email) {
		const normalized = email.trim().toLowerCase();
		const local = normalized.split("@")[0];
		if (lowered === normalized || (local.length >= 4 && lowered.includes(local)))
			return "Your password must not contain your email address.";
	}
	return null;
}
