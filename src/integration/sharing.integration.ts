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
import { GET as getReferences } from "@/app/api/v1/notes/[id]/references/route";
import { GET as listNotes, POST as createNote } from "@/app/api/v1/notes/route";
import { GET as tree } from "@/app/api/v1/notes/tree/route";
import { GET as folders } from "@/app/api/v1/folders/route";
import { GET as search } from "@/app/api/v1/search/route";
import { GET as listShares, POST as share } from "@/app/api/v1/shares/route";
import { DELETE as deleteShare, PATCH as patchShare } from "@/app/api/v1/shares/[id]/route";
import { GET as sharedWithMe } from "@/app/api/v1/shared/route";
import { POST as mcp } from "@/app/api/v1/mcp/route";

if (
	process.env.PALACE_INTEGRATION_TEST !== "1" ||
	!/^\/palace_test(?:_[a-z0-9_]+)?$/.test(new URL(process.env.DATABASE_URL ?? "http://invalid").pathname)
)
	throw new Error("Run only through npm run test:integration with a disposable test database.");

const ORIGIN = "http://localhost:3000";
const recipientToken = generateToken();
let owner: string, ownerEmail: string, recipient: string, recipientEmail: string;
let rootFolder: string, childFolder: string;
let inRoot: string, inChild: string, unshared: string, archived: string;

/** A browser-session request as `userId`. */
function as(userId: string, path: string, method = "GET", body?: unknown) {
	session.userId = userId;
	return new Request(`${ORIGIN}/api/v1/${path}`, {
		method,
		headers: { Origin: ORIGIN, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
}
function withToken(path: string, method = "GET", body?: unknown) {
	session.userId = null;
	return new Request(`${ORIGIN}/api/v1/${path}`, {
		method,
		headers: {
			Authorization: `Bearer ${recipientToken.token}`,
			...(body === undefined ? {} : { "Content-Type": "application/json" }),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
type Shared = {
	roots: Array<{ shareId: string; kind: string; id: string; permission: string }>;
	folders: Array<{ id: string; permission: string }>;
	notes: Array<{ id: string; permission: string }>;
};
async function shared(): Promise<Shared> {
	const response = await sharedWithMe(as(recipient, "shared"));
	expect(response.status).toBe(200);
	return response.json();
}
async function shareWithRecipient(target: { noteId?: string; folderId?: string }, permission: "view" | "edit") {
	const response = await share(as(owner, "shares", "POST", { ...target, email: recipientEmail, permission }));
	expect([200, 201]).toContain(response.status);
	return (await response.json()).share as { id: string; permission: string };
}

beforeAll(async () => {
	const user = (label: string) =>
		prisma.user.create({
			data: { email: `test-share-${label}-${randomUUID()}@example.invalid`, passwordHash: "test-only" },
		});
	const ownerUser = await user("owner");
	owner = ownerUser.id;
	ownerEmail = ownerUser.email;
	const recipientUser = await user("recipient");
	recipient = recipientUser.id;
	recipientEmail = recipientUser.email.toUpperCase();
	rootFolder = (await prisma.folder.create({ data: { userId: owner, name: "Shared root" } })).id;
	childFolder = (await prisma.folder.create({ data: { userId: owner, name: "Child", parentId: rootFolder } })).id;
	const note = (
		title: string,
		folderId: string | null,
		extra: { archivedAt?: Date; contentMarkdown?: string } = {},
	) => prisma.note.create({ data: { userId: owner, folderId, title, ...extra } }).then((row) => row.id);
	unshared = await note("UNSHARED_SECRET", null, { contentMarkdown: "UNSHARED_SECRET_BODY" });
	inRoot = await note("In root", rootFolder, { contentMarkdown: "See [[UNSHARED_SECRET]] and [[In child]]" });
	inChild = await note("In child", childFolder);
	archived = await note("ARCHIVED_SECRET", rootFolder, { archivedAt: new Date() });
	await prisma.apiToken.create({
		data: {
			userId: recipient,
			name: "Integration",
			tokenHash: recipientToken.tokenHash,
			displayHint: recipientToken.displayHint,
			scopes: ["read", "write"],
		},
	});
});
afterAll(async () => {
	session.userId = null;
	await prisma.user.deleteMany({ where: { id: { in: [owner, recipient].filter(Boolean) } } });
	await prisma.$disconnect();
});

describe("sharing through the /api/v1 handlers", () => {
	it("gives a recipient nothing before anything is shared", async () => {
		expect(await shared()).toEqual({ roots: [], folders: [], notes: [] });
		expect((await getNote(as(recipient, `notes/${inRoot}`), ctx(inRoot))).status).toBe(404);
	});

	it("rejects sharing with yourself, with unknown people and of foreign items", async () => {
		const self = await share(
			as(owner, "shares", "POST", { noteId: inRoot, email: ownerEmail, permission: "view" }),
		);
		expect(self.status).toBe(400);
		const unknown = await share(
			as(owner, "shares", "POST", { noteId: inRoot, email: "nobody@example.invalid", permission: "view" }),
		);
		expect(unknown.status).toBe(404);
		const foreign = await share(
			as(recipient, "shares", "POST", { noteId: inRoot, email: recipientEmail, permission: "view" }),
		);
		expect(foreign.status).toBe(404);
	});

	it("shares a folder recursively and live, but never unshared or archived notes", async () => {
		const folderShare = await shareWithRecipient({ folderId: rootFolder }, "view");
		expect(folderShare.permission).toBe("view");
		const listed = await shared();
		expect(listed.roots).toEqual([expect.objectContaining({ kind: "folder", id: rootFolder, permission: "view" })]);
		expect(listed.folders.map((folder) => folder.id).sort()).toEqual([childFolder, rootFolder].sort());
		expect(listed.notes.map((note) => note.id).sort()).toEqual([inChild, inRoot].sort());
		expect(JSON.stringify(listed)).not.toMatch(/UNSHARED_SECRET|ARCHIVED_SECRET/);

		expect((await getNote(as(recipient, `notes/${inChild}`), ctx(inChild))).status).toBe(200);
		expect((await getNote(as(recipient, `notes/${unshared}`), ctx(unshared))).status).toBe(404);
		expect((await getNote(as(recipient, `notes/${archived}`), ctx(archived))).status).toBe(404);

		// Live: a note added later is covered; a note moved out of the subtree no longer is.
		const later = (await prisma.note.create({ data: { userId: owner, folderId: childFolder, title: "Later" } })).id;
		expect((await shared()).notes.map((note) => note.id)).toContain(later);
		await prisma.note.update({ where: { id: later }, data: { folderId: null } });
		expect((await getNote(as(recipient, `notes/${later}`), ctx(later))).status).toBe(404);
		expect((await shared()).notes.map((note) => note.id)).not.toContain(later);
	});

	it("keeps shared items out of the recipient's own lists, tree, folders and search", async () => {
		for (const [handler, path] of [
			[listNotes, "notes"],
			[tree, "notes/tree"],
			[folders, "folders"],
			[search, "search?q=In"],
		] as const) {
			const response = await handler(as(recipient, path));
			expect(response.status).toBe(200);
			const text = await response.text();
			expect(text).not.toContain(inRoot);
			expect(text).not.toContain(rootFolder);
		}
	});

	it("shows the owner which items are shared", async () => {
		const body = await (await folders(as(owner, "folders"))).json();
		const byId = new Map(
			body.folders.map((folder: { id: string; isShared: boolean }) => [folder.id, folder.isShared]),
		);
		expect(byId.get(rootFolder)).toBe(true);
		expect(byId.get(childFolder)).toBe(false);
		const shares = await (await listShares(as(owner, `shares?folderId=${rootFolder}`))).json();
		expect(shares.shares).toHaveLength(1);
		expect(shares.shares[0].recipient.id).toBe(recipient);
		expect((await listShares(as(recipient, `shares?folderId=${rootFolder}`))).status).toBe(404);
	});

	it("resolves links against the owner's notes and hides ones the recipient cannot open", async () => {
		const response = await getReferences(as(recipient, `notes/${inRoot}/references`), ctx(inRoot));
		expect(response.status).toBe(200);
		const { wikilinks } = await response.json();
		expect(wikilinks).toEqual(
			expect.arrayContaining([
				{ rawTargetTitle: "UNSHARED_SECRET", targetNoteId: null, targetTitle: null },
				{ rawTargetTitle: "In child", targetNoteId: inChild, targetTitle: "In child" },
			]),
		);
	});

	it("separates view from edit", async () => {
		const view = await getNote(as(recipient, `notes/${inRoot}`), ctx(inRoot));
		const note = await view.json();
		expect(note.access).toEqual({ role: "view", owner: expect.objectContaining({ id: owner }) });
		expect((await patchNote(as(recipient, `notes/${inRoot}`, "PATCH", { title: "x" }), ctx(inRoot))).status).toBe(
			403,
		);
		expect((await createNote(as(recipient, "notes", "POST", { folderId: rootFolder }))).status).toBe(403);

		// Sharing again updates the permission instead of duplicating the share.
		const upgraded = await shareWithRecipient({ folderId: rootFolder }, "edit");
		expect(upgraded.permission).toBe("edit");
		expect(await prisma.share.count({ where: { recipientId: recipient } })).toBe(1);

		const saved = await patchNote(
			as(recipient, `notes/${inRoot}`, "PATCH", { title: "Edited by recipient", expectedVersion: note.version }),
			ctx(inRoot),
		);
		expect(saved.status).toBe(200);
		expect((await saved.json()).version).toBe(note.version + 1);
		const row = await prisma.note.findUniqueOrThrow({ where: { id: inRoot } });
		expect(row.title).toBe("Edited by recipient");
		expect(row.userId).toBe(owner);

		for (const change of [{ tags: ["x"] }, { folderId: null }, { isPinned: true }, { archived: true }]) {
			expect((await patchNote(as(recipient, `notes/${inRoot}`, "PATCH", change), ctx(inRoot))).status).toBe(403);
		}
		expect((await prisma.note.findUniqueOrThrow({ where: { id: inRoot } })).archivedAt).toBeNull();

		const created = await createNote(
			as(recipient, "notes", "POST", { folderId: childFolder, title: "By recipient" }),
		);
		expect(created.status).toBe(201);
		const createdNote = await created.json();
		expect(createdNote.userId).toBe(owner);
		expect(createdNote.access.role).toBe("edit");
		expect((await createNote(as(recipient, "notes", "POST", { folderId: childFolder, tags: ["x"] }))).status).toBe(
			403,
		);
	});

	it("rejects a stale save with edit_conflict and writes nothing", async () => {
		const { version } = await (await getNote(as(owner, `notes/${inChild}`), ctx(inChild))).json();
		const first = await patchNote(
			as(owner, `notes/${inChild}`, "PATCH", { contentMarkdown: "owner edit", expectedVersion: version }),
			ctx(inChild),
		);
		expect(first.status).toBe(200);
		const stale = await patchNote(
			as(recipient, `notes/${inChild}`, "PATCH", { contentMarkdown: "recipient edit", expectedVersion: version }),
			ctx(inChild),
		);
		expect(stale.status).toBe(409);
		expect((await stale.json()).error.code).toBe("edit_conflict");
		const row = await prisma.note.findUniqueOrThrow({ where: { id: inChild } });
		expect(row.contentMarkdown).toBe("owner edit");
		expect(row.version).toBe(version + 1);
	});

	it("never gives personal access tokens or MCP shared access", async () => {
		expect((await getNote(withToken(`notes/${inRoot}`), ctx(inRoot))).status).toBe(404);
		expect((await getReferences(withToken(`notes/${inRoot}/references`), ctx(inRoot))).status).toBe(404);
		expect((await patchNote(withToken(`notes/${inRoot}`, "PATCH", { title: "token" }), ctx(inRoot))).status).toBe(
			404,
		);
		expect((await createNote(withToken("notes", "POST", { folderId: rootFolder }))).status).toBe(400);
		expect((await sharedWithMe(withToken("shared"))).status).toBe(403);
		expect(
			(await share(withToken("shares", "POST", { noteId: inRoot, email: recipientEmail, permission: "edit" })))
				.status,
		).toBe(403);

		const response = await mcp(
			new Request(`${ORIGIN}/api/v1/mcp`, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${recipientToken.token}`,
					"Content-Type": "application/json",
					Accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: { name: "get_note", arguments: { id: inRoot } },
				}),
			}),
		);
		const body = await response.json();
		expect(body.result.isError).toBe(true);
		expect(JSON.stringify(body)).not.toContain("Edited by recipient");
	});

	it("revokes access immediately, by the owner or by the recipient", async () => {
		const noteShare = await shareWithRecipient({ noteId: unshared }, "view");
		expect((await getNote(as(recipient, `notes/${unshared}`), ctx(unshared))).status).toBe(200);
		const { roots } = await shared();
		const folderShare = roots.find((root) => root.kind === "folder")!;

		expect(
			(
				await patchShare(
					as(recipient, `shares/${noteShare.id}`, "PATCH", { permission: "edit" }),
					ctx(noteShare.id),
				)
			).status,
		).toBe(404);
		expect((await deleteShare(as(recipient, `shares/${noteShare.id}`, "DELETE"), ctx(noteShare.id))).status).toBe(
			200,
		);
		expect((await getNote(as(recipient, `notes/${unshared}`), ctx(unshared))).status).toBe(404);

		expect(
			(await deleteShare(as(owner, `shares/${folderShare.shareId}`, "DELETE"), ctx(folderShare.shareId))).status,
		).toBe(200);
		expect((await getNote(as(recipient, `notes/${inRoot}`), ctx(inRoot))).status).toBe(404);
		expect(await shared()).toEqual({ roots: [], folders: [], notes: [] });
	});
});
