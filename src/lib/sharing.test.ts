import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ queryRaw: vi.fn(), noteFind: vi.fn(), folderFind: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
	prisma: {
		$queryRaw: mocks.queryRaw,
		note: { findFirst: mocks.noteFind },
		folder: { findFirst: mocks.folderFind },
	},
}));
import {
	allowsSharedAccess,
	filterReferencesForRecipient,
	noteAccessFor,
	permissionName,
	resolveFolderAccess,
	resolveNoteAccess,
	strongestPermission,
} from "@/lib/sharing";
import { noteUpdateSchema, shareCreateSchema, shareListQuerySchema, shareUpdateSchema } from "@/lib/validation";

const note = { id: "note", userId: "owner", folderId: "folder", archivedAt: null };

beforeEach(() => {
	vi.resetAllMocks();
	mocks.queryRaw.mockResolvedValue([]);
});

describe("permission rules", () => {
	it("maps database and wire permissions and lets edit beat view", () => {
		expect(permissionName("EDIT")).toBe("edit");
		expect(permissionName("VIEW")).toBe("view");
		expect(strongestPermission([])).toBeNull();
		expect(strongestPermission(["VIEW", "VIEW"])).toBe("view");
		expect(strongestPermission(["VIEW", "EDIT"])).toBe("edit");
		expect(strongestPermission(["view", "edit"])).toBe("edit");
	});

	it("grants shared access to browser sessions only", () => {
		const scopes = new Set(["read", "write"] as const);
		expect(allowsSharedAccess({ userId: "u", method: "session", scopes })).toBe(true);
		expect(allowsSharedAccess({ userId: "u", method: "personal_access_token", scopes, credentialId: "t" })).toBe(
			false,
		);
	});
});

describe("note access", () => {
	it("recognises the owner without querying shares", async () => {
		expect(await noteAccessFor("owner", note, { allowShared: true })).toEqual({
			role: "owner",
			ownerId: "owner",
			folderVisible: true,
		});
		expect(mocks.queryRaw).not.toHaveBeenCalled();
	});

	it("never consults shares unless shared access is allowed", async () => {
		mocks.queryRaw.mockResolvedValue([{ permission: "EDIT", folderId: null }]);
		expect(await noteAccessFor("recipient", note)).toBeNull();
		expect(mocks.queryRaw).not.toHaveBeenCalled();
	});

	it("hides archived notes from recipients", async () => {
		mocks.queryRaw.mockResolvedValue([{ permission: "EDIT", folderId: null }]);
		expect(await noteAccessFor("recipient", { ...note, archivedAt: new Date() }, { allowShared: true })).toBeNull();
	});

	it("returns null without any covering share", async () => {
		expect(await noteAccessFor("recipient", note, { allowShared: true })).toBeNull();
	});

	it("takes the strongest covering share and notes whether the folder is visible", async () => {
		mocks.queryRaw.mockResolvedValue([
			{ permission: "VIEW", folderId: null },
			{ permission: "EDIT", folderId: "ancestor" },
		]);
		expect(await noteAccessFor("recipient", note, { allowShared: true })).toEqual({
			role: "edit",
			ownerId: "owner",
			folderVisible: true,
		});
		mocks.queryRaw.mockResolvedValue([{ permission: "VIEW", folderId: null }]);
		expect(await noteAccessFor("recipient", note, { allowShared: true })).toEqual({
			role: "view",
			ownerId: "owner",
			folderVisible: false,
		});
	});

	it("looks notes up by owner unless shared access is allowed", async () => {
		mocks.noteFind.mockResolvedValue(null);
		await resolveNoteAccess("recipient", "note");
		expect(mocks.noteFind.mock.calls[0][0].where).toEqual({ id: "note", userId: "recipient" });
		await resolveNoteAccess("recipient", "note", { allowShared: true });
		expect(mocks.noteFind.mock.calls[1][0].where).toEqual({ id: "note" });
	});

	it("resolves folder access through ancestor shares", async () => {
		mocks.folderFind.mockResolvedValue({ userId: "owner" });
		mocks.queryRaw.mockResolvedValue([{ permission: "VIEW", folderId: "parent" }]);
		expect(await resolveFolderAccess("recipient", "child", { allowShared: true })).toEqual({
			role: "view",
			ownerId: "owner",
		});
		mocks.queryRaw.mockResolvedValue([]);
		expect(await resolveFolderAccess("recipient", "child", { allowShared: true })).toBeNull();
	});
});

it("shows recipients only references to notes they can open", async () => {
	mocks.queryRaw.mockResolvedValue([{ id: "visible" }]);
	const result = await filterReferencesForRecipient("recipient", "owner", {
		wikilinks: [
			{ rawTargetTitle: "Visible", targetNoteId: "visible", targetTitle: "Visible" },
			{ rawTargetTitle: "Private", targetNoteId: "private", targetTitle: "Private" },
			{ rawTargetTitle: "Missing", targetNoteId: null, targetTitle: null },
		],
		backlinks: [{ id: "visible" }, { id: "private" }],
	});
	expect(result.wikilinks).toEqual([
		{ rawTargetTitle: "Visible", targetNoteId: "visible", targetTitle: "Visible" },
		{ rawTargetTitle: "Private", targetNoteId: null, targetTitle: null },
		{ rawTargetTitle: "Missing", targetNoteId: null, targetTitle: null },
	]);
	expect(result.backlinks).toEqual([{ id: "visible" }]);
});

describe("sharing validation", () => {
	it("accepts expectedVersion only alongside a change", () => {
		expect(noteUpdateSchema.safeParse({ title: "x", expectedVersion: 3 }).success).toBe(true);
		expect(noteUpdateSchema.safeParse({ expectedVersion: 3 }).success).toBe(false);
		expect(noteUpdateSchema.safeParse({ title: "x", expectedVersion: 0 }).success).toBe(false);
		expect(noteUpdateSchema.safeParse({ title: "x", expectedVersion: 1.5 }).success).toBe(false);
	});

	it("requires exactly one share target and a known permission", () => {
		const base = { email: "a@example.com", permission: "view" };
		expect(shareCreateSchema.safeParse({ ...base, noteId: "n" }).success).toBe(true);
		expect(shareCreateSchema.safeParse({ ...base, folderId: "f" }).success).toBe(true);
		expect(shareCreateSchema.safeParse(base).success).toBe(false);
		expect(shareCreateSchema.safeParse({ ...base, noteId: "n", folderId: "f" }).success).toBe(false);
		expect(shareCreateSchema.safeParse({ ...base, noteId: "n", permission: "owner" }).success).toBe(false);
		expect(shareCreateSchema.safeParse({ ...base, noteId: "n", email: "not-an-email" }).success).toBe(false);
		expect(shareCreateSchema.safeParse({ ...base, noteId: "n", ownerId: "x" }).success).toBe(false);
		expect(shareListQuerySchema.safeParse({}).success).toBe(false);
		expect(shareListQuerySchema.safeParse({ folderId: "f" }).success).toBe(true);
		expect(shareUpdateSchema.safeParse({ permission: "edit" }).success).toBe(true);
		expect(shareUpdateSchema.safeParse({ permission: "admin" }).success).toBe(false);
	});
});
