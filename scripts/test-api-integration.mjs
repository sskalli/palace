import { spawnSync } from "node:child_process";
const target = process.env.TEST_DATABASE_URL;
if (!target)
	throw new Error("Set TEST_DATABASE_URL to a disposable PostgreSQL database named palace_test or palace_test_*.");
const url = new URL(target);
if (
	!/^postgres(ql)?:$/.test(url.protocol) ||
	!/^palace_test(?:_[a-z0-9_]+)?$/.test(decodeURIComponent(url.pathname.slice(1)))
)
	throw new Error("Refusing database: its name must be palace_test or palace_test_*.");
for (const configured of [process.env.DATABASE_URL, process.env.DIRECT_URL]) {
	if (!configured) continue;
	const current = new URL(configured);
	if (current.hostname === url.hostname && current.port === url.port && current.pathname === url.pathname)
		throw new Error("TEST_DATABASE_URL must not target the application's DATABASE_URL.");
}
const env = {
	...process.env,
	DATABASE_URL: target,
	DIRECT_URL: target,
	PALACE_INTEGRATION_TEST: "1",
	AUTH_URL: "http://localhost:3000",
};
for (const args of [
	["prisma", "generate"],
	["prisma", "migrate", "deploy"],
	["vitest", "run", "--config", "vitest.integration.config.mts"],
]) {
	const result = spawnSync("npx", args, { env, stdio: "inherit" });
	if (result.status !== 0) process.exit(result.status ?? 1);
}
