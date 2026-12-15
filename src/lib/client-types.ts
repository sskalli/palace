export interface FolderSummary {
	pending?: boolean;
	id: string;
	name: string;
	parentId: string | null;
	_count?: { notes: number };
	/** True when the owner has shared this exact folder with at least one person. */
	isShared?: boolean;
}

/** A note, as shown in the sidebar tree. */
/** Drag & drop data type carrying a note id. */
export const NOTE_DRAG_TYPE = "application/x-palace-note";

export interface TreeNote {
	pending?: boolean;
	id: string;
	title: string;
	folderId: string | null;
	isPinned: boolean;
	/** True when the owner has shared this exact note with at least one person. */
	isShared?: boolean;
}

export interface TagSummary {
	id: string;
	name: string;
	normalizedName: string;
}

export interface NoteSummary {
	id: string;
	title: string;
	preview: string;
	updatedAt: string;
	isPinned: boolean;
	folder: { id: string; name: string } | null;
	tags: Array<{ id: string; name: string }>;
}

export interface NoteDetail {
	referencesLoaded?: boolean;
	referencesError?: boolean;
	backlinksLimited?: boolean;
	id: string;
	title: string;
	contentMarkdown: string;
	updatedAt: string;
	createdAt: string;
	isPinned: boolean;
	archivedAt: string | null;
	folderId: string | null;
	folder: { id: string; name: string } | null;
	tags: Array<{ id: string; name: string }>;
	wikilinks: Array<{
		rawTargetTitle: string;
		targetNoteId: string | null;
		targetTitle: string | null;
	}>;
	backlinks: Array<{ id: string; title: string; updatedAt: string }>;
	/** Increments whenever the title or body changes; sent back as `expectedVersion` when saving. */
	version?: number;
	/** How the signed-in user can reach this note. Missing means the caller owns it. */
	access?: NoteAccess;
}

export type SharePermission = "view" | "edit";

export interface ShareUser {
	id: string;
	email: string;
	name: string | null;
}

export interface NoteAccess {
	role: "owner" | SharePermission;
	/** Per the contract always present; typed as nullable so a missing profile never breaks the editor. */
	owner: ShareUser | null;
}

/** True unless the note was shared with the signed-in user by someone else. */
export function isOwnNote(note: Pick<NoteDetail, "access">): boolean {
	return !note.access || note.access.role === "owner";
}

/** One person a note or folder is shared with, as seen by its owner. */
export interface ShareEntry {
	id: string;
	permission: SharePermission;
	createdAt: string;
	recipient: ShareUser;
}

/** A share that gave the signed-in user access to a note or folder. */
export interface SharedRoot {
	shareId: string;
	kind: "folder" | "note";
	id: string;
	permission: SharePermission;
	owner: ShareUser;
}

export interface SharedFolder {
	id: string;
	name: string;
	parentId: string | null;
	permission: SharePermission;
}

export interface SharedNote {
	id: string;
	title: string;
	folderId: string | null;
	permission: SharePermission;
}

/** `GET /api/v1/shared`. */
export interface SharedWithMe {
	roots: SharedRoot[];
	folders: SharedFolder[];
	notes: SharedNote[];
}

export interface SearchResult {
	id: string;
	title: string;
	preview: string;
	folder: { id: string; name: string } | null;
	tags: Array<{ id: string; name: string }>;
	updatedAt: string;
}
