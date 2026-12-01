import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
	session: vi.fn(),
	findToken: vi.fn(),
	search: vi.fn(),
	createNote: vi.fn(),
	archive: vi.fn(),
}));
vi.mock("@/lib/http", () => ({ getAuthenticatedUserId: mocks.session }));
vi.mock("@/lib/prisma", () => ({
	prisma: { apiToken: { findUnique: mocks.findToken, updateMany: vi.fn(async () => ({ count: 1 })) } },
}));
vi.mock("@/lib/services/search", () => ({ searchNotes: mocks.search }));
vi.mock("@/lib/services/notes", () => ({
	createNote: mocks.createNote,
	setNoteArchived: mocks.archive,
	getNote: vi.fn(),
	getNoteReferences: vi.fn(),
	listNotes: vi.fn(),
	updateNote: vi.fn(),
}));
import { generateToken } from "@/lib/api/tokens";
import { GET, POST } from "./route";

const token = generateToken().token;
function rpc(method: string, params: unknown, headers: Record<string, string> = { Authorization: `Bearer ${token}` }) {
	return new Request("https://palace.example/api/v1/mcp", {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
			"MCP-Protocol-Version": "2025-06-18",
			...headers,
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
	});
}
async function call(name: string, args: unknown) {
	const response = await POST(rpc("tools/call", { name, arguments: args }));
	expect(response.status).toBe(200);
	return (await response.json()).result as { isError?: boolean; content: Array<{ text: string }> };
}

beforeEach(() => {
	vi.resetAllMocks();
	mocks.session.mockResolvedValue("cookie-user");
	mocks.findToken.mockResolvedValue({
		id: "token-id",
		userId: "token-owner",
		scopes: ["read"],
		expiresAt: null,
		revokedAt: null,
		lastUsedAt: new Date(),
	});
});

describe("MCP endpoint", () => {
	it("requires a bearer token and ignores the session cookie", async () => {
		const response = await POST(rpc("tools/list", {}, { Cookie: "authjs.session-token=x" }));
		expect(response.status).toBe(401);
		expect(response.headers.get("WWW-Authenticate")).toMatch(/^Bearer /);
		expect(mocks.session).not.toHaveBeenCalled();
	});

	it("rejects invalid tokens", async () => {
		mocks.findToken.mockResolvedValue(null);
		expect((await POST(rpc("tools/list", {}))).status).toBe(401);
	});

	it("initializes statelessly and lists the tools", async () => {
		const init = await POST(
			rpc("initialize", {
				protocolVersion: "2025-06-18",
				capabilities: {},
				clientInfo: { name: "test", version: "1" },
			}),
		);
		expect(init.status).toBe(200);
		expect(init.headers.get("mcp-session-id")).toBeNull();
		const list = await POST(rpc("tools/list", {}));
		const names = (await list.json()).result.tools.map((tool: { name: string }) => tool.name);
		expect(names).toEqual(
			expect.arrayContaining([
				"search_notes",
				"list_notes",
				"get_note",
				"create_note",
				"update_note",
				"archive_note",
				"unarchive_note",
				"list_folders",
				"create_folder",
				"update_folder",
				"list_tags",
			]),
		);
		expect(names.some((name: string) => /delete/.test(name))).toBe(false);
	});

	it("runs read tools as the token owner through the shared service", async () => {
		mocks.search.mockResolvedValue({ results: [{ id: "n1", title: "Hit" }], nextCursor: null });
		const result = await call("search_notes", { query: "hit", limit: 5 });
		expect(result.isError).toBeFalsy();
		expect(JSON.parse(result.content[0].text).results[0].id).toBe("n1");
		expect(mocks.search).toHaveBeenCalledWith("token-owner", { q: "hit", limit: 5 });
	});

	it("enforces the write scope per tool", async () => {
		const result = await call("create_note", { title: "Nope" });
		expect(result.isError).toBe(true);
		expect(JSON.parse(result.content[0].text).error.code).toBe("insufficient_scope");
		expect(mocks.createNote).not.toHaveBeenCalled();

		mocks.findToken.mockResolvedValue({
			id: "token-id",
			userId: "token-owner",
			scopes: ["read", "write"],
			expiresAt: null,
			revokedAt: null,
			lastUsedAt: new Date(),
		});
		mocks.archive.mockResolvedValue({ id: "n1", archivedAt: "now" });
		expect((await call("archive_note", { id: "n1" })).isError).toBeFalsy();
		expect(mocks.archive).toHaveBeenCalledWith("token-owner", "n1", true);
	});

	it("does not offer server-initiated streams", async () => {
		expect(GET().status).toBe(405);
	});
});
