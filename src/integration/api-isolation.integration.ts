import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
const session = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/http", async (original) => ({
	...(await original<typeof import("@/lib/http")>()),
	getAuthenticatedUserId: async () => session.userId,
}));
import { prisma } from "@/lib/prisma";
import { generateToken } from "@/lib/api/tokens";
import { GET as getNote, PATCH as patchNote } from "@/app/api/v1/notes/[id]/route";
import { POST as archiveNote } from "@/app/api/v1/notes/[id]/archive/route";
import { DELETE as deleteNote } from "@/app/api/v1/notes/[id]/permanent/route";
import { GET as getReferences } from "@/app/api/v1/notes/[id]/references/route";
import { GET as listNotes, POST as createNote } from "@/app/api/v1/notes/route";
import { GET as tree } from "@/app/api/v1/notes/tree/route";
import { GET as search } from "@/app/api/v1/search/route";
import { GET as tags } from "@/app/api/v1/tags/route";
import { GET as folders, POST as createFolder } from "@/app/api/v1/folders/route";
import { PATCH as patchFolder, DELETE as deleteFolder } from "@/app/api/v1/folders/[id]/route";
import { GET as exportNotes } from "@/app/api/v1/export/markdown/route";
import { GET as listTokens, POST as issueToken } from "@/app/api/v1/tokens/route";
import { DELETE as revokeToken } from "@/app/api/v1/tokens/[id]/route";
import { POST as mcp } from "@/app/api/v1/mcp/route";

if (
	process.env.PALACE_INTEGRATION_TEST !== "1" ||
	!/^\/palace_test(?:_[a-z0-9_]+)?$/.test(new URL(process.env.DATABASE_URL ?? "http://invalid").pathname)
)
	throw new Error("Run only through npm run test:integration with a disposable test database.");

const ORIGIN = "http://localhost:3000";
let a: string, b: string, noteId: string, folderId: string, tokenId: string;
const full = generateToken(),
	read = generateToken(),
	expired = generateToken(),
	revoked = generateToken();
function req(path: string, method = "GET", body?: unknown, secret = full.token) {
	return new Request(`${ORIGIN}/api/v1/${path}`, {
		method,
		headers: {
			Authorization: `Bearer ${secret}`,
			...(body === undefined ? {} : { "Content-Type": "application/json" }),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});
}
function cookieReq(path: string, method = "GET", body?: unknown) {
	return new Request(`${ORIGIN}/api/v1/${path}`, {
		method,
		headers: { Origin: ORIGIN, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

beforeAll(async () => {
	const user = (label: string) =>
		prisma.user.create({
			data: { email: `test-${label}-${randomUUID()}@example.invalid`, passwordHash: "test-only" },
		});
	a = (await user("a")).id;
	b = (await user("b")).id;
	folderId = (await prisma.folder.create({ data: { userId: b, name: "FOREIGN_SECRET_FOLDER" } })).id;
	noteId = (
		await prisma.note.create({
			data: {
				userId: b,
				folderId,
				title: "FOREIGN_SECRET_NOTE",
				contentMarkdown: "FOREIGN_SECRET_BODY",
				archivedAt: new Date(),
			},
		})
	).id;
	await prisma.note.create({
		data: { userId: b, title: "FOREIGN_SECRET_ACTIVE", contentMarkdown: "FOREIGN_SECRET" },
	});
	await prisma.tag.create({
		data: {
			userId: b,
			name: "FOREIGN_SECRET_TAG",
			normalizedName: "foreign_secret_tag",
			noteTags: { create: { noteId } },
		},
	});
	for (const [value, scopes, expiresAt, revokedAt] of [
		[full, ["read", "write"], null, null],
		[read, ["read"], new Date(Date.now() + 3600000), null],
		[expired, ["read", "write"], new Date(Date.now() - 1000), null],
		[revoked, ["read", "write"], null, new Date()],
	] as const) {
		const row = await prisma.apiToken.create({
			data: {
				userId: a,
				name: "Integration",
				tokenHash: value.tokenHash,
				displayHint: value.displayHint,
				scopes: [...scopes],
				expiresAt,
				revokedAt,
			},
		});
		if (value === full) tokenId = row.id;
	}
});
afterAll(async () => {
	await prisma.user.deleteMany({ where: { id: { in: [a, b].filter(Boolean) } } });
	await prisma.$disconnect();
});

describe("database-backed tenant isolation through the /api/v1 handlers", () => {
	it("does not disclose another tenant through lists, tree, search or tags", async () => {
		for (const [handler, path] of [
			[listNotes, "notes"],
			[listNotes, "notes?view=archived"],
			[tree, "notes/tree"],
			[search, "search?q=FOREIGN_SECRET"],
			[tags, "tags"],
			[folders, "folders"],
		] as const) {
			const response = await handler(req(path));
			expect(response.status).toBe(200);
			expect(await response.text()).not.toContain("FOREIGN_SECRET");
		}
	});

	it("rejects foreign cursors instead of paging through another tenant", async () => {
		expect((await listNotes(req(`notes?view=archived&cursor=${noteId}`))).status).toBe(400);
		expect((await folders(req(`folders?cursor=${folderId}`))).status).toBe(400);
	});

	it("returns 404 for foreign note reads, references and mutations", async () => {
		expect((await getNote(req(`notes/${noteId}`), ctx(noteId))).status).toBe(404);
		expect((await getReferences(req(`notes/${noteId}/references`), ctx(noteId))).status).toBe(404);
		expect((await patchNote(req(`notes/${noteId}`, "PATCH", { title: "hijack" }), ctx(noteId))).status).toBe(404);
		expect((await archiveNote(req(`notes/${noteId}/archive`, "POST"), ctx(noteId))).status).toBe(404);
		expect((await prisma.note.findUniqueOrThrow({ where: { id: noteId } })).title).toBe("FOREIGN_SECRET_NOTE");
	});

	it("rejects foreign folder mutations and foreign parent/note assignments", async () => {
		expect((await patchFolder(req(`folders/${folderId}`, "PATCH", { name: "hijack" }), ctx(folderId))).status).toBe(
			404,
		);
		expect((await createNote(req("notes", "POST", { folderId }))).status).toBe(400);
		expect((await createFolder(req("folders", "POST", { name: "Own", parentId: folderId }))).status).toBe(400);
		const own = await prisma.note.create({ data: { userId: a } });
		expect((await patchNote(req(`notes/${own.id}`, "PATCH", { folderId }), ctx(own.id))).status).toBe(400);
	});

	it("never lets tokens hard-delete, export or manage tokens", async () => {
		expect((await deleteNote(req(`notes/${noteId}/permanent`, "DELETE"), ctx(noteId))).status).toBe(403);
		expect((await deleteFolder(req(`folders/${folderId}`, "DELETE"), ctx(folderId))).status).toBe(403);
		expect((await exportNotes(req("export/markdown"))).status).toBe(403);
		expect((await listTokens(req("tokens"))).status).toBe(403);
		expect(await prisma.note.count({ where: { id: noteId } })).toBe(1);
	});

	it("keeps session hard deletes and exports scoped to the session owner", async () => {
		session.userId = a;
		expect((await deleteNote(cookieReq(`notes/${noteId}/permanent`, "DELETE"), ctx(noteId))).status).toBe(404);
		expect((await deleteFolder(cookieReq(`folders/${folderId}`, "DELETE"), ctx(folderId))).status).toBe(404);
		expect((await exportNotes(cookieReq(`export/markdown?noteId=${noteId}`))).status).toBe(404);
		expect((await exportNotes(cookieReq(`export/markdown?folderId=${folderId}`))).status).toBe(404);
		const archive = await exportNotes(cookieReq("export/markdown"));
		expect(Buffer.from(await archive.arrayBuffer()).toString()).not.toContain("FOREIGN_SECRET");
		session.userId = null;
	});

	it("enforces scopes, expiry and revocation without falling back to cookies", async () => {
		session.userId = a;
		expect((await createNote(req("notes", "POST", {}, read.token))).status).toBe(403);
		for (const secret of [expired.token, revoked.token, "bad-token"])
			expect((await listNotes(req("notes", "GET", undefined, secret))).status).toBe(401);
		session.userId = b;
		expect((await revokeToken(cookieReq(`tokens/${tokenId}`, "DELETE"), ctx(tokenId))).status).toBe(404);
		session.userId = null;
	});

	it("requires same-origin cookies, issues once-only secrets and revokes them immediately", async () => {
		session.userId = a;
		const crossSite = new Request(`${ORIGIN}/api/v1/tokens`, {
			method: "POST",
			headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
			body: JSON.stringify({ name: "x", scopes: ["read"] }),
		});
		expect((await issueToken(crossSite)).status).toBe(403);
		const response = await issueToken(cookieReq("tokens", "POST", { name: "Issued", scopes: ["write"] }));
		expect(response.status).toBe(201);
		const created = await response.json();
		expect(created.token).toMatch(/^palace_pat_/);
		expect(created.scopes).toEqual(["read", "write"]);
		expect(created.tokenHash).toBeUndefined();
		expect(await (await listTokens(cookieReq("tokens"))).text()).not.toContain(created.token);
		expect((await listNotes(req("notes", "GET", undefined, created.token))).status).toBe(200);
		expect((await revokeToken(cookieReq(`tokens/${created.id}`, "DELETE"), ctx(created.id))).status).toBe(200);
		expect((await listNotes(req("notes", "GET", undefined, created.token))).status).toBe(401);
		session.userId = null;
	});

	it("scopes MCP tools to the token owner", async () => {
		const response = await mcp(
			new Request(`${ORIGIN}/api/v1/mcp`, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${full.token}`,
					"Content-Type": "application/json",
					Accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: { name: "get_note", arguments: { id: noteId } },
				}),
			}),
		);
		const body = await response.json();
		expect(body.result.isError).toBe(true);
		expect(JSON.stringify(body)).not.toContain("FOREIGN_SECRET");
	});
});
