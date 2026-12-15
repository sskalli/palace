import { describe, expect, it } from "vitest";
import { buildSharedTree, type SharedTopItem } from "./shared-tree";
import type { SharedFolder, SharedNote, SharedRoot } from "./client-types";

const owner = { id: "o", email: "owner@example.com", name: null };
const root = (kind: SharedRoot["kind"], id: string, shareId = `share-${id}`): SharedRoot => ({
	shareId,
	kind,
	id,
	permission: "view",
	owner,
});
const folder = (id: string, parentId: string | null, permission: SharedFolder["permission"] = "view") => ({
	id,
	name: id,
	parentId,
	permission,
});
const note = (id: string, folderId: string | null): SharedNote => ({ id, title: id, folderId, permission: "view" });

/** A compact picture of the tree: `name[share]{children; notes}`. */
function outline(items: SharedTopItem[]): string[] {
	const folderOutline = (node: Extract<SharedTopItem, { kind: "folder" }>["folder"]): string => {
		const inner = [...node.children.map(folderOutline), ...node.notes.map((entry) => entry.id)];
		return inner.length ? `${node.id}{${inner.join(",")}}` : node.id;
	};
	return items.map((item) => {
		const share = item.share ? `[${item.share.shareId}]` : "";
		return item.kind === "folder" ? `${folderOutline(item.folder)}${share}` : `${item.note.id}${share}`;
	});
}

describe("buildSharedTree", () => {
	it("is empty when nothing is shared", () => {
		expect(buildSharedTree({ roots: [], folders: [], notes: [] })).toEqual([]);
	});

	it("puts roots with invisible parents at the top level and nests their contents", () => {
		const tree = buildSharedTree({
			roots: [root("folder", "work"), root("note", "loose")],
			folders: [folder("work", "invisible-parent"), folder("sub", "work")],
			notes: [note("in-sub", "sub"), note("in-work", "work"), note("loose", "invisible-folder")],
		});
		expect(outline(tree)).toEqual(["work{sub{in-sub},in-work}[share-work]", "loose[share-loose]"]);
	});

	it("shows a root nested in another visible root only once, inside its ancestor", () => {
		const tree = buildSharedTree({
			roots: [root("folder", "outer"), root("folder", "inner"), root("note", "direct")],
			folders: [folder("outer", null), folder("inner", "outer")],
			notes: [note("direct", "inner")],
		});
		expect(outline(tree)).toEqual(["outer{inner{direct}}[share-outer]"]);
	});

	it("keeps folders and notes listed in roots at the top level when their parent is unknown", () => {
		const tree = buildSharedTree({
			roots: [root("folder", "b"), root("folder", "a"), root("note", "n")],
			folders: [folder("a", "x"), folder("b", "y")],
			notes: [note("n", null)],
		});
		// The API's order (by name) is kept; folders come before notes.
		expect(outline(tree)).toEqual(["a[share-a]", "b[share-b]", "n[share-n]"]);
	});

	it("carries per-item permissions and ignores duplicate notes", () => {
		const tree = buildSharedTree({
			roots: [root("folder", "f")],
			folders: [folder("f", null, "edit"), folder("g", "f", "edit")],
			notes: [note("n", "g"), note("n", "g")],
		});
		const top = tree[0];
		expect(top.kind).toBe("folder");
		if (top.kind !== "folder") return;
		expect(top.folder.permission).toBe("edit");
		expect(top.folder.children[0].permission).toBe("edit");
		expect(top.folder.children[0].notes).toHaveLength(1);
	});

	it("survives parent cycles in inconsistent data", () => {
		const tree = buildSharedTree({
			roots: [root("folder", "a")],
			folders: [folder("a", "b"), folder("b", "a")],
			notes: [],
		});
		expect(outline(tree)).toEqual(["a[share-a]", "b"]);
	});
});
