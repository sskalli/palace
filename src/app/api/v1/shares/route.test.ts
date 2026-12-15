import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
const mocks = vi.hoisted(() => ({
	session: vi.fn(),
	findToken: vi.fn(),
	noteFind: vi.fn(),
	folderFind: vi.fn(),
	userUnique: vi.fn(),
	userFirst: vi.fn(),
	shareUnique: vi.fn(),
	shareCreate: vi.fn(),
	shareUpdate: vi.fn(),
	shareUpdateMany: vi.fn(),
	shareDeleteMany: vi.fn(),
	shareFindMany: vi.fn(),
	shareFindFirst: vi.fn(),
	queryRaw: vi.fn(),
}));
vi.mock("@/lib/http", () => ({ getAuthenticatedUserId: mocks.session }));
vi.mock("@/lib/prisma", () => ({
	prisma: {
		note: { findFirst: mocks.noteFind },
		folder: { findFirst: mocks.folderFind },
		user: { findUnique: mocks.userUnique, findFirst: mocks.userFirst },
		share: {
			findUnique: mocks.shareUnique,
			create: mocks.shareCreate,
			update: mocks.shareUpdate,
			updateMany: mocks.shareUpdateMany,
			deleteMany: mocks.shareDeleteMany,
			findMany: mocks.shareFindMany,
			findFirst: mocks.shareFindFirst,
		},
		apiToken: { findUnique: mocks.findToken, updateMany: vi.fn(async () => ({ count: 1 })) },
		$queryRaw: mocks.queryRaw,
	},
}));
import { generateToken } from "@/lib/api/tokens";
import { RATE_LIMITS } from "@/lib/rate-limit";
import { GET, POST } from "./route";
import { DELETE, PATCH } from "./[id]/route";
import { GET as shared } from "../shared/route";

const recipient = { id: "recipient", email: "friend@example.com", name: "Friend" };
const shareRow = (permission = "EDIT") => ({
	id: "share",
	permission,
	createdAt: "2026-12-15T00:00:00.000Z",
	recipient,
});
const session = { "Sec-Fetch-Site": "same-origin" };
function request(path: string, method = "GET", body?: unknown, headers: Record<string, string> = session) {
	return new Request(`http://localhost/api/v1/${path}`, {
		method,
		headers: { ...headers, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
}
const share = (body: unknown) => POST(request("shares", "POST", body));
const ctx = { params: Promise.resolve({ id: "share" }) };

beforeEach(() => {
	vi.resetAllMocks();
	mocks.session.mockResolvedValue("owner");
	mocks.noteFind.mockResolvedValue({ id: "note" });
	mocks.folderFind.mockResolvedValue({ id: "folder" });
	mocks.userUnique.mockResolvedValue({ id: "recipient" });
	mocks.shareUnique.mockResolvedValue(null);
	mocks.shareCreate.mockResolvedValue(shareRow());
	mocks.shareUpdate.mockResolvedValue(shareRow("VIEW"));
});

describe("POST /api/v1/shares", () => {
	it("creates a share by exact email and returns lowercase permissions", async () => {
		const response = await share({ noteId: "note", email: " Friend@Example.com ", permission: "edit" });
		expect(response.status).toBe(201);
		expect(await response.json()).toEqual({
			share: { id: "share", permission: "edit", createdAt: "2026-12-15T00:00:00.000Z", recipient },
		});
		expect(mocks.userUnique).toHaveBeenCalledWith(
			expect.objectContaining({ where: { email: "friend@example.com" } }),
		);
		expect(mocks.shareCreate.mock.calls[0][0].data).toEqual({
			ownerId: "owner",
			recipientId: "recipient",
			noteId: "note",
			permission: "EDIT",
		});
	});

	it("falls back to a case-insensitive match for legacy mixed-case emails", async () => {
		mocks.userUnique.mockResolvedValue(null);
		mocks.userFirst.mockResolvedValue({ id: "recipient" });
		expect((await share({ folderId: "folder", email: "friend@example.com", permission: "view" })).status).toBe(201);
		expect(mocks.userFirst.mock.calls[0][0].where).toEqual({
			email: { equals: "friend@example.com", mode: "insensitive" },
		});
	});

	it("updates the permission when sharing again with the same person", async () => {
		mocks.shareUnique.mockResolvedValue({ id: "share" });
		const response = await share({ folderId: "folder", email: "friend@example.com", permission: "view" });
		expect(response.status).toBe(200);
		expect((await response.json()).share.permission).toBe("view");
		expect(mocks.shareCreate).not.toHaveBeenCalled();
		expect(mocks.shareUpdate.mock.calls[0][0].where).toEqual({
			folderId_recipientId: { folderId: "folder", recipientId: "recipient" },
		});
	});

	it("turns a concurrent duplicate into a permission update", async () => {
		mocks.shareCreate.mockRejectedValue(
			new Prisma.PrismaClientKnownRequestError("Duplicate", { code: "P2002", clientVersion: "6.12.0" }),
		);
		expect((await share({ noteId: "note", email: "friend@example.com", permission: "view" })).status).toBe(200);
		expect(mocks.shareUpdate).toHaveBeenCalled();
	});

	it("reports unknown emails, foreign items and self-shares", async () => {
		mocks.userUnique.mockResolvedValue(null);
		mocks.userFirst.mockResolvedValue(null);
		const unknown = await share({ noteId: "note", email: "nobody@example.com", permission: "view" });
		expect(unknown.status).toBe(404);
		expect((await unknown.json()).error.message).toBe("No Palace user with that email.");

		mocks.noteFind.mockResolvedValue(null);
		expect((await share({ noteId: "foreign", email: "friend@example.com", permission: "view" })).status).toBe(404);
		expect(mocks.noteFind.mock.calls.at(-1)?.[0].where).toEqual({ id: "foreign", userId: "owner" });

		mocks.noteFind.mockResolvedValue({ id: "note" });
		mocks.userUnique.mockResolvedValue({ id: "owner" });
		expect((await share({ noteId: "note", email: "me@example.com", permission: "view" })).status).toBe(400);
		expect(mocks.shareCreate).not.toHaveBeenCalled();
	});

	it("rejects invalid bodies", async () => {
		expect((await share({ email: "friend@example.com", permission: "view" })).status).toBe(400);
		expect(
			(await share({ noteId: "n", folderId: "f", email: "friend@example.com", permission: "view" })).status,
		).toBe(400);
		expect((await share({ noteId: "n", email: "friend@example.com", permission: "owner" })).status).toBe(400);
	});

	it("rate limits recipient lookups per account", async () => {
		mocks.userUnique.mockResolvedValue(null);
		mocks.userFirst.mockResolvedValue(null);
		for (let attempt = 0; attempt < RATE_LIMITS.shareLookup.limit; attempt++) {
			expect((await share({ noteId: "note", email: `x${attempt}@example.com`, permission: "view" })).status).toBe(
				404,
			);
		}
		const limited = await share({ noteId: "note", email: "last@example.com", permission: "view" });
		expect(limited.status).toBe(429);
		expect(limited.headers.get("Retry-After")).toBeTruthy();
		expect(mocks.userUnique).toHaveBeenCalledTimes(RATE_LIMITS.shareLookup.limit);
	});
});

describe("managing shares", () => {
	it("lists an owned item's shares and 404s for foreign items", async () => {
		mocks.shareFindMany.mockResolvedValue([shareRow("VIEW")]);
		const response = await GET(request("shares?noteId=note"));
		expect(response.status).toBe(200);
		expect((await response.json()).shares[0].permission).toBe("view");
		expect(mocks.shareFindMany.mock.calls[0][0].where).toEqual({ ownerId: "owner", noteId: "note" });
		mocks.folderFind.mockResolvedValue(null);
		expect((await GET(request("shares?folderId=foreign"))).status).toBe(404);
		expect((await GET(request("shares"))).status).toBe(400);
	});

	it("changes permissions for the owner only", async () => {
		mocks.shareUpdateMany.mockResolvedValue({ count: 1 });
		mocks.shareFindFirst.mockResolvedValue(shareRow("VIEW"));
		const response = await PATCH(request("shares/share", "PATCH", { permission: "view" }), ctx);
		expect(response.status).toBe(200);
		expect(mocks.shareUpdateMany.mock.calls[0][0]).toEqual({
			where: { id: "share", ownerId: "owner" },
			data: { permission: "VIEW" },
		});
		mocks.shareUpdateMany.mockResolvedValue({ count: 0 });
		expect((await PATCH(request("shares/share", "PATCH", { permission: "edit" }), ctx)).status).toBe(404);
	});

	it("lets the owner or the recipient delete a share", async () => {
		mocks.shareDeleteMany.mockResolvedValue({ count: 1 });
		const response = await DELETE(request("shares/share", "DELETE"), ctx);
		expect(await response.json()).toEqual({ deleted: true });
		expect(mocks.shareDeleteMany.mock.calls[0][0].where).toEqual({
			id: "share",
			OR: [{ ownerId: "owner" }, { recipientId: "owner" }],
		});
		mocks.shareDeleteMany.mockResolvedValue({ count: 0 });
		expect((await DELETE(request("shares/share", "DELETE"), ctx)).status).toBe(404);
	});
});

describe("GET /api/v1/shared", () => {
	it("merges shares into roots, folders and notes with effective permissions", async () => {
		const owner = { id: "owner2", email: "o@example.com", name: null };
		mocks.session.mockResolvedValue("recipient");
		mocks.shareFindMany.mockResolvedValue([
			{
				id: "s1",
				noteId: null,
				folderId: "root",
				permission: "VIEW",
				owner,
				note: null,
				folder: { name: "Root" },
			},
			{
				id: "s2",
				noteId: "direct",
				folderId: null,
				permission: "EDIT",
				owner,
				note: { title: "Direct", archivedAt: null },
				folder: null,
			},
			{
				id: "s3",
				noteId: "archived",
				folderId: null,
				permission: "EDIT",
				owner,
				note: { title: "Gone", archivedAt: new Date() },
				folder: null,
			},
		]);
		mocks.queryRaw
			.mockResolvedValueOnce([
				{ id: "child", name: "Child", parentId: "root", canEdit: false },
				{ id: "root", name: "Root", parentId: "elsewhere", canEdit: false },
			])
			.mockResolvedValueOnce([
				{ id: "direct", title: "Direct", folderId: "root" },
				{ id: "inner", title: "", folderId: "child" },
			]);
		const response = await shared(request("shared"));
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			roots: [
				{ shareId: "s2", kind: "note", id: "direct", permission: "edit", owner },
				{ shareId: "s1", kind: "folder", id: "root", permission: "view", owner },
			],
			folders: [
				{ id: "child", name: "Child", parentId: "root", permission: "view" },
				{ id: "root", name: "Root", parentId: "elsewhere", permission: "view" },
			],
			notes: [
				{ id: "direct", title: "Direct", folderId: "root", permission: "edit" },
				{ id: "inner", title: "Untitled note", folderId: "child", permission: "view" },
			],
		});
		expect(mocks.shareFindMany.mock.calls[0][0].where).toEqual({ recipientId: "recipient" });
	});
});

describe("tokens", () => {
	it("cannot list, create, change or delete shares, or list shared items", async () => {
		mocks.findToken.mockResolvedValue({
			id: "token-id",
			userId: "owner",
			scopes: ["read", "write"],
			expiresAt: null,
			revokedAt: null,
			lastUsedAt: new Date(),
		});
		const bearer = { Authorization: `Bearer ${generateToken().token}` };
		const responses = [
			await GET(request("shares?noteId=note", "GET", undefined, bearer)),
			await POST(request("shares", "POST", { noteId: "n", email: "a@b.co", permission: "view" }, bearer)),
			await PATCH(request("shares/share", "PATCH", { permission: "view" }, bearer), ctx),
			await DELETE(request("shares/share", "DELETE", undefined, bearer), ctx),
			await shared(request("shared", "GET", undefined, bearer)),
		];
		expect(responses.map((response) => response.status)).toEqual([403, 403, 403, 403, 403]);
		expect(mocks.shareFindMany).not.toHaveBeenCalled();
		expect(mocks.shareCreate).not.toHaveBeenCalled();
	});
});
