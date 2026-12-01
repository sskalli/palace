import { beforeEach, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
const mocks = vi.hoisted(() => ({
	noteFind: vi.fn(),
	noteCreate: vi.fn(),
	folderFind: vi.fn(),
	folderCreate: vi.fn(),
	noteCount: vi.fn(),
	folderCount: vi.fn(),
}));
vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/http", async (original) => ({
	...(await original<typeof import("@/lib/http")>()),
	getAuthenticatedUserId: async () => "user",
}));
vi.mock("@/lib/prisma", () => {
	const db = {
		note: { findFirst: mocks.noteFind, create: mocks.noteCreate, count: mocks.noteCount },
		folder: { findFirst: mocks.folderFind, create: mocks.folderCreate, count: mocks.folderCount },
	};
	return { prisma: { ...db, $transaction: (work: (tx: typeof db) => unknown) => work(db) } };
});
import { POST as createNote } from "@/app/api/v1/notes/route";
import { POST as createFolder } from "@/app/api/v1/folders/route";
import { ACCOUNT_LIMITS } from "@/lib/abuse-controls";
const id = "a30a4c63-b2a1-4ea2-9a80-254f32adfa96";
const note = { id, title: "", contentMarkdown: "", folder: null, noteTags: [] };
const folder = { id, name: "Projects", parentId: null };
const request = (body: unknown) =>
	new Request("http://localhost/api/v1", {
		method: "POST",
		headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" },
		body: JSON.stringify(body),
	});
beforeEach(() => {
	vi.resetAllMocks();
	mocks.noteCount.mockResolvedValue(0);
	mocks.folderCount.mockResolvedValue(0);
});
it("returns an owned note on a repeated creation ID without another write", async () => {
	mocks.noteFind.mockResolvedValue(note);
	const response = await createNote(request({ id }));
	expect(response.status).toBe(200);
	expect((await response.json()).id).toBe(id);
	expect(mocks.noteFind).toHaveBeenCalledWith(expect.objectContaining({ where: { id, userId: "user" } }));
	expect(mocks.noteCreate).not.toHaveBeenCalled();
});
it("reconciles concurrent creation retries after the primary-key conflict", async () => {
	mocks.noteFind.mockResolvedValueOnce(null).mockResolvedValueOnce(note);
	mocks.noteCreate.mockRejectedValue(
		new Prisma.PrismaClientKnownRequestError("Duplicate", { code: "P2002", clientVersion: "6.12.0" }),
	);
	const response = await createNote(request({ id }));
	expect(response.status).toBe(200);
	expect((await response.json()).id).toBe(id);
});
it("creates a blank note with its stable client ID and no relationship writes", async () => {
	mocks.noteFind.mockResolvedValue(null);
	mocks.noteCreate.mockResolvedValue(note);
	const response = await createNote(request({ id }));
	expect(response.status).toBe(201);
	expect(mocks.noteCreate.mock.calls[0][0].data.id).toBe(id);
});
it("returns an owned folder on a repeated creation ID without another write", async () => {
	mocks.folderFind.mockResolvedValue(folder);
	const response = await createFolder(request({ id, name: "Projects" }));
	expect(await response.json()).toEqual(folder);
	expect(mocks.folderCreate).not.toHaveBeenCalled();
	expect(mocks.folderFind).toHaveBeenCalledWith(expect.objectContaining({ where: { id, userId: "user" } }));
});
it("reports a concurrent sibling folder-name conflict", async () => {
	mocks.folderFind.mockResolvedValue(null);
	mocks.folderCreate.mockRejectedValue(
		new Prisma.PrismaClientKnownRequestError("Duplicate folder", { code: "P2002", clientVersion: "6.12.0" }),
	);
	const response = await createFolder(request({ name: "Projects" }));
	expect(response.status).toBe(409);
	expect((await response.json()).error.code).toBe("conflict");
});
it("rejects invalid client IDs and injected ownership fields with validation details", async () => {
	const invalid = await createNote(request({ id: "bad" }));
	expect(invalid.status).toBe(400);
	expect(await invalid.json()).toMatchObject({
		error: { code: "invalid_request", details: [expect.objectContaining({ path: "id" })] },
	});
	expect((await createFolder(request({ name: "Projects", userId: "other" }))).status).toBe(400);
	expect(mocks.noteCreate).not.toHaveBeenCalled();
	expect(mocks.folderCreate).not.toHaveBeenCalled();
});

it("refuses creation at the account quota without writing", async () => {
	mocks.noteCount.mockResolvedValue(ACCOUNT_LIMITS.note);
	mocks.folderCount.mockResolvedValue(ACCOUNT_LIMITS.folder);
	const noteResponse = await createNote(request({ title: "One more" }));
	expect(noteResponse.status).toBe(409);
	expect((await noteResponse.json()).error.code).toBe("quota_exceeded");
	expect((await createFolder(request({ name: "One more" }))).status).toBe(409);
	expect(mocks.noteCreate).not.toHaveBeenCalled();
	expect(mocks.folderCreate).not.toHaveBeenCalled();
});

it("bounds derived-link work before creating a note", async () => {
	const contentMarkdown = Array.from({ length: 501 }, (_, index) => `[[Note ${index}]]`).join(" ");
	expect((await createNote(request({ contentMarkdown }))).status).toBe(400);
	expect(mocks.noteCreate).not.toHaveBeenCalled();
});
