import type { SharedFolder, SharedNote, SharedRoot, SharedWithMe } from "@/lib/client-types";

export interface SharedFolderNode extends SharedFolder {
	children: SharedFolderNode[];
	notes: SharedNote[];
}

/** A top-level item of the "Shared" section. `share` is missing only for orphans the API listed without a root. */
export type SharedTopItem =
	| { kind: "folder"; folder: SharedFolderNode; share?: SharedRoot }
	| { kind: "note"; note: SharedNote; share?: SharedRoot };

/**
 * Nests `GET /api/v1/shared` for the sidebar. Folders and notes whose parent folder is visible sit inside it, even
 * when they are shared directly too (a root nested in another visible root is shown once). Everything else is
 * top-level: shared roots whose parent the user cannot see, and directly shared notes outside visible folders.
 * Keeps the API's order (by name/title), top-level folders before top-level notes.
 */
export function buildSharedTree({ roots, folders, notes }: SharedWithMe): SharedTopItem[] {
	const nodes = new Map<string, SharedFolderNode>(
		folders.map((folder) => [folder.id, { ...folder, children: [], notes: [] }]),
	);
	const folderRoots = new Map<string, SharedRoot>();
	const noteRoots = new Map<string, SharedRoot>();
	for (const root of roots) (root.kind === "folder" ? folderRoots : noteRoots).set(root.id, root);

	// True when `ancestorId` is `id` itself or above it, following visible parents (cycle-safe).
	const isWithin = (id: string, ancestorId: string) => {
		const seen = new Set<string>();
		for (let current = nodes.get(id); current && !seen.has(current.id);) {
			if (current.id === ancestorId) return true;
			seen.add(current.id);
			current = current.parentId ? nodes.get(current.parentId) : undefined;
		}
		return false;
	};

	const top: SharedTopItem[] = [];
	for (const node of nodes.values()) {
		const parent = node.parentId ? nodes.get(node.parentId) : undefined;
		if (parent && !isWithin(parent.id, node.id)) parent.children.push(node);
		else top.push({ kind: "folder", folder: node, share: folderRoots.get(node.id) });
	}
	const seenNotes = new Set<string>();
	for (const note of notes) {
		if (seenNotes.has(note.id)) continue;
		seenNotes.add(note.id);
		const folder = note.folderId ? nodes.get(note.folderId) : undefined;
		if (folder) folder.notes.push(note);
		else top.push({ kind: "note", note, share: noteRoots.get(note.id) });
	}
	return top;
}
