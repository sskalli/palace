import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/auth", () => ({ handlers: { GET: mocks.get, POST: mocks.post } }));
import { POST } from "./route";

beforeEach(() => vi.resetAllMocks());

it("rejects oversized Auth.js bodies before Auth.js parses credentials", async () => {
	const request = new NextRequest("http://localhost/api/auth/callback/credentials", {
		method: "POST",
		body: "a".repeat(16 * 1024 + 1),
	});
	expect((await POST(request)).status).toBe(413);
	expect(mocks.post).not.toHaveBeenCalled();
});

it("passes the original credential form through after checking its size", async () => {
	const body = "email=user%40example.org&password=password123&csrfToken=token";
	mocks.post.mockResolvedValue(new Response("ok"));
	const request = new NextRequest("http://localhost/api/auth/callback/credentials", {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "203.0.113.7" },
		body,
	});
	expect((await POST(request)).status).toBe(200);
	const forwarded = mocks.post.mock.calls[0][0] as NextRequest;
	expect(await forwarded.text()).toBe(body);
	expect(forwarded.headers.get("content-type")).toBe("application/x-www-form-urlencoded");
	expect(forwarded.headers.get("x-forwarded-for")).toBe("203.0.113.7");
});

it("rejects invalid UTF-8 bodies", async () => {
	const request = new NextRequest("http://localhost/api/auth/callback/credentials", {
		method: "POST",
		body: new Uint8Array([255]),
	});
	expect((await POST(request)).status).toBe(400);
	expect(mocks.post).not.toHaveBeenCalled();
});
