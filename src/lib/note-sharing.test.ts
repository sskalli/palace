import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
const mocks = vi.hoisted(() => ({
	session: vi.fn(),
	findToken: vi.fn(),
	noteFind: vi.fn(),
	noteUpdate: vi.fn(),
	noteCreate: vi.fn(),
	noteCount: vi.fn(),
	noteFindOrThrow: vi.fn(),
	folderFind: vi.fn(),
	tags: vi.fn(),
	shareFind: vi.fn(),
	queryRaw: vi.fn(),
	refreshLinks: vi.fn(),
	resolveLinks: vi.fn(),
	replaceTags: vi.fn(),
}));
vi.mock("@/lib/http", () => ({ getAuthenticatedUserId: mocks.session }));
vi.mock("@/lib/prisma", () => {
	const db = {
		note: {
			findFirst: mocks.noteFind,
			update: mocks.noteUpdate,
			create: mocks.noteCreate,
			count: mocks.noteCount,
			findFirstOrThrow: mocks.noteFindOrThrow,
		},
		folder: { findFirst: mocks.folderFind, count: vi.fn() },
		noteTag: { findMany: mocks.tags },
		share: { findMany: mocks.shareFind },
		apiToken: { findUnique: mocks.findToken, updateMany: vi.fn(async () => ({ count: 1 })) },
		$queryRaw: mocks.queryRaw,
	};
	return { prisma: { ...db, $transaction: (work: (tx: typeof db) => unknown) => work(db) } };
});
vi.mock("@/lib/notes", async (original) => ({
	...(await original<typeof import("@/lib/notes")>()),
	refreshNoteLinks: mocks.refreshLinks,
	resolveLiveWikilinks: mocks.resolveLinks,
	replaceNoteTags: mocks.replaceTags,
}));
import { GET, PATCH } from "@/app/api/v1/notes/[id]/route";
import { GET as references } from "@/app/api/v1/notes/[id]/references/route";
import { POST as createNote } from "@/app/api/v1/notes/route";
import { generateToken } from "@/lib/api/tokens";

const OWNER = "owner";
const RECIPIENT = "recipient";
const owner = { id: OWNER, email: "owner@example.com", name: null };
const sharedNote = {
	id: "note",
	userId: OWNER,
	folderId: "folder",
	title: "Shared",
	contentMarkdown: "[[Target]]",
	archivedAt: null,
	version: 4,
	folder: { id: "folder", name: "Projects" },
	noteTags: [],
	user: owner,
};
const p2025 = () => new Prisma.PrismaClientKnownRequestError("No record", { code: "P2025", clientVersion: "6.12.0" });
const ctx = { params: Promise.resolve({ id: "note" }) };
const session = { "Sec-Fetch-Site": "same-origin" };

function request(method: string, body?: unknown, headers: Record<string, string> = session) {
	return new Request("http://localhost/api/v1/notes/note", {
		method,
		headers: { ...headers, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
}
/** The note exists, is owned by OWNER and is shared with RECIPIENT with `permission` (or not at all). */
function shareAs(permission: "VIEW" | "EDIT" | null, { viaFolder = false } = {}) {
	mocks.noteFind.mockImplementation(async ({ where }: { where: { userId?: string } }) =>
		where.userId === undefined || where.userId === OWNER ? sharedNote : null,
	);
	mocks.queryRaw.mockResolvedValueOnce(permission ? [{ permission, folderId: viaFolder ? "folder" : null }] : []);
}
const updateCalls = () => mocks.noteUpdate.mock.calls.map(([args]) => args);

beforeEach(() => {
	vi.resetAllMocks();
	mocks.session.mockResolvedValue(OWNER);
	mocks.queryRaw.mockResolvedValue([]);
	mocks.resolveLinks.mockImplementation(async (_userId: string, note: object) => ({ ...note, wikilinks: [] }));
	mocks.noteUpdate.mockImplementation(async ({ where }: { where: { id: string; userId: string } }) => {
		if (where.userId !== OWNER) throw p2025();
		return { id: where.id, updatedAt: "now", archivedAt: null, version: 5 };
	});
});

describe("versions and edit conflicts", () => {
	it("increments the version on title or body saves and conditions the write on expectedVersion", async () => {
		const response = await PATCH(request("PATCH", { title: "New", expectedVersion: 4 }), ctx);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ id: "note", updatedAt: "now", version: 5 });
		expect(updateCalls()[0].where).toEqual({ id: "note", userId: OWNER, version: 4 });
		expect(updateCalls()[0].data.version).toEqual({ increment: 1 });
	});

	it("does not bump the version for pins and moves", async () => {
		await PATCH(request("PATCH", { isPinned: true }), ctx);
		expect(updateCalls()[0].data.version).toBeUndefined();
		expect(updateCalls()[0].where).toEqual({ id: "note", userId: OWNER });
	});

	it("rejects a stale title save with edit_conflict", async () => {
		mocks.noteUpdate.mockRejectedValue(p2025());
		mocks.noteFind.mockResolvedValue({ version: 5 });
		const response = await PATCH(request("PATCH", { title: "New", expectedVersion: 4 }), ctx);
		expect(response.status).toBe(409);
		expect((await response.json()).error.code).toBe("edit_conflict");
	});

	it("rejects a stale body save before rewriting links or the note", async () => {
		mocks.noteFind.mockResolvedValue({ contentMarkdown: "old", version: 7 });
		const response = await PATCH(request("PATCH", { contentMarkdown: "[[New]]", expectedVersion: 6 }), ctx);
		expect(response.status).toBe(409);
		expect((await response.json()).error.code).toBe("edit_conflict");
		expect(mocks.refreshLinks).not.toHaveBeenCalled();
		expect(mocks.noteUpdate).not.toHaveBeenCalled();
	});

	it("still reports a foreign folder when the version matches", async () => {
		mocks.noteUpdate.mockRejectedValue(p2025());
		mocks.noteFind.mockResolvedValue({ version: 4 });
		const response = await PATCH(request("PATCH", { folderId: "foreign", expectedVersion: 4 }), ctx);
		expect(response.status).toBe(400);
	});
});

describe("recipients", () => {
	beforeEach(() => mocks.session.mockResolvedValue(RECIPIENT));

	it("reads a shared note with its version and access", async () => {
		shareAs("EDIT", { viaFolder: true });
		const response = await GET(request("GET"), ctx);
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.version).toBe(4);
		expect(body.access).toEqual({ role: "edit", owner });
		expect(body.folder).toEqual({ id: "folder", name: "Projects" });
		expect(body.user).toBeUndefined();
	});

	it("hides the folder of a note shared on its own", async () => {
		shareAs("VIEW");
		const body = await (await GET(request("GET"), ctx)).json();
		expect(body.access.role).toBe("view");
		expect(body.folder).toBeNull();
		expect(body.folderId).toBe("folder");
	});

	it("returns 404 without a covering share", async () => {
		shareAs(null);
		expect((await GET(request("GET"), ctx)).status).toBe(404);
		shareAs(null);
		expect((await PATCH(request("PATCH", { title: "x" }), ctx)).status).toBe(404);
		expect(updateCalls().every((call) => call.where.userId === RECIPIENT)).toBe(true);
	});

	it("forbids view recipients from saving", async () => {
		shareAs("VIEW");
		const response = await PATCH(request("PATCH", { title: "x" }), ctx);
		expect(response.status).toBe(403);
		expect(updateCalls().some((call) => call.where.userId === OWNER)).toBe(false);
	});

	it("forbids edit recipients from moving, tagging, pinning or archiving", async () => {
		for (const change of [{ folderId: null }, { tags: ["x"] }, { isPinned: true }, { archived: true }]) {
			shareAs("EDIT");
			const response = await PATCH(request("PATCH", { title: "x", ...change }), ctx);
			expect(response.status).toBe(403);
		}
		expect(updateCalls().some((call) => call.where.userId === OWNER)).toBe(false);
		expect(mocks.replaceTags).not.toHaveBeenCalled();
	});

	it("lets edit recipients save the title against the owner's active note", async () => {
		shareAs("EDIT");
		const response = await PATCH(request("PATCH", { title: "Renamed", expectedVersion: 4 }), ctx);
		expect(response.status).toBe(200);
		expect((await response.json()).version).toBe(5);
		expect(updateCalls().at(-1).where).toEqual({ id: "note", userId: OWNER, archivedAt: null, version: 4 });
	});

	it("maintains links as the owner and hides targets the recipient cannot open", async () => {
		shareAs("EDIT");
		mocks.queryRaw.mockResolvedValueOnce([]); // accessibleNoteIds: the target is not shared
		mocks.resolveLinks.mockResolvedValue({
			wikilinks: [{ rawTargetTitle: "Secret", targetNoteId: "secret", targetTitle: "Secret" }],
		});
		const response = await PATCH(request("PATCH", { contentMarkdown: "[[Secret]]" }), ctx);
		expect(response.status).toBe(200);
		expect(mocks.refreshLinks).toHaveBeenCalledWith(expect.anything(), OWNER, "note", "[[Secret]]");
		expect(mocks.resolveLinks).toHaveBeenCalledWith(OWNER, expect.anything());
		expect((await response.json()).wikilinks).toEqual([
			{ rawTargetTitle: "Secret", targetNoteId: null, targetTitle: null },
		]);
	});

	it("filters backlinks to notes the recipient can open", async () => {
		mocks.noteFind.mockImplementation(async ({ where }: { where: { userId?: string } }) => {
			if (where.userId === RECIPIENT) return null;
			if (where.userId === undefined) return sharedNote;
			return {
				contentMarkdown: "",
				incomingLinks: [
					{ sourceNote: { id: "visible", title: "Visible", updatedAt: "now" } },
					{ sourceNote: { id: "private", title: "Private", updatedAt: "now" } },
				],
			};
		});
		mocks.queryRaw.mockResolvedValueOnce([{ permission: "VIEW", folderId: null }]);
		mocks.queryRaw.mockResolvedValueOnce([{ id: "visible" }]);
		const response = await references(request("GET"), ctx);
		expect(response.status).toBe(200);
		expect((await response.json()).backlinks).toEqual([{ id: "visible", title: "Visible", updatedAt: "now" }]);
	});

	it("creates notes in an edit-shared folder as the folder owner, without tags", async () => {
		mocks.folderFind.mockResolvedValue({ userId: OWNER });
		mocks.queryRaw.mockResolvedValueOnce([{ permission: "EDIT", folderId: "folder" }]);
		const tagged = await createNote(request("POST", { folderId: "folder", tags: ["x"] }));
		expect(tagged.status).toBe(403);
		expect(mocks.noteCreate).not.toHaveBeenCalled();

		mocks.queryRaw.mockResolvedValueOnce([{ permission: "EDIT", folderId: "folder" }]);
		mocks.noteCount.mockResolvedValue(0);
		mocks.noteCreate.mockResolvedValue({ ...sharedNote, id: "new", contentMarkdown: "", noteTags: undefined });
		const response = await createNote(request("POST", { folderId: "folder", title: "From recipient" }));
		expect(response.status).toBe(201);
		const data = mocks.noteCreate.mock.calls[0][0].data;
		expect(data.user).toEqual({ connect: { id: OWNER } });
		expect(data.folder).toEqual({ connect: { id: "folder", userId: OWNER } });
		expect(mocks.noteCount).toHaveBeenCalledWith({ where: { userId: OWNER } });
		expect((await response.json()).access).toEqual({ role: "edit", owner });
	});

	it("refuses note creation in a view-only shared folder", async () => {
		mocks.folderFind.mockResolvedValue({ userId: OWNER });
		mocks.queryRaw.mockResolvedValueOnce([{ permission: "VIEW", folderId: "folder" }]);
		expect((await createNote(request("POST", { folderId: "folder" }))).status).toBe(403);
		expect(mocks.noteCreate).not.toHaveBeenCalled();
	});
});

describe("personal access tokens", () => {
	beforeEach(() => {
		mocks.findToken.mockResolvedValue({
			id: "token-id",
			userId: RECIPIENT,
			scopes: ["read", "write"],
			expiresAt: null,
			revokedAt: null,
			lastUsedAt: new Date(),
		});
	});
	const bearer = { Authorization: `Bearer ${generateToken().token}` };

	it("never get shared access, even to notes shared with the token owner", async () => {
		shareAs("EDIT");
		expect((await GET(request("GET", undefined, bearer), ctx)).status).toBe(404);
		expect((await references(request("GET", undefined, bearer), ctx)).status).toBe(404);
		expect((await PATCH(request("PATCH", { title: "x" }, bearer), ctx)).status).toBe(404);
		expect(mocks.queryRaw).not.toHaveBeenCalled();
		expect(updateCalls().every((call) => call.where.userId === RECIPIENT)).toBe(true);
		expect(mocks.noteFind.mock.calls.every(([args]) => args.where.userId === RECIPIENT)).toBe(true);
	});
});
