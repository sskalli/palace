"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiAll, errorText } from "@/lib/api-client";
import { isOwnNote, type FolderSummary, type NoteDetail, type TagSummary, type TreeNote } from "@/lib/client-types";
import type { NoteDraft } from "@/lib/note-store";

/** Merge local changes made while a navigation snapshot was loading. */
export function mergeNavigation<T extends { id: string }>(rows: T[], changes: Map<string, T | null>) {
	const merged = new Map(rows.map((row) => [row.id, row]));
	for (const [id, row] of changes) {
		if (row) merged.set(id, row);
		else merged.delete(id);
	}
	return [...merged.values()];
}
export function useNavigation(onError: (message: string) => void) {
	const [folders, setFolders] = useState<FolderSummary[]>([]);
	const [tags, setTags] = useState<TagSummary[]>([]);
	const [treeNotes, setTreeNotes] = useState<TreeNote[]>([]);
	const latest = useRef({ folders: 0, notes: 0, tags: 0 });
	const noteChanges = useRef(new Map<string, TreeNote | null>());
	const folderChanges = useRef(new Map<string, FolderSummary | null>());
	const reloadFolders = useCallback(async () => {
		const ticket = ++latest.current.folders;
		for (const [id, folder] of folderChanges.current) if (!folder?.pending) folderChanges.current.delete(id);
		try {
			const rows = await apiAll<FolderSummary, "folders">("/api/v1/folders?limit=1000", "folders");
			if (ticket === latest.current.folders)
				setFolders(mergeNavigation(rows, folderChanges.current).sort((a, b) => a.name.localeCompare(b.name)));
		} catch (cause) {
			if (ticket === latest.current.folders) onError(errorText(cause, "Folders could not be loaded."));
		}
	}, [onError]);
	const reloadTags = useCallback(async () => {
		const ticket = ++latest.current.tags;
		try {
			const rows = await apiAll<TagSummary, "tags">("/api/v1/tags?limit=1000", "tags");
			if (ticket === latest.current.tags) setTags(rows);
		} catch (cause) {
			if (ticket === latest.current.tags) onError(errorText(cause, "Tags could not be loaded."));
		}
	}, [onError]);
	const reloadTree = useCallback(async () => {
		const ticket = ++latest.current.notes;
		for (const [id, note] of noteChanges.current) if (!note?.pending) noteChanges.current.delete(id);
		try {
			// The sidebar tree deliberately shows at most the first 2,000 notes by title.
			const rows = await apiAll<TreeNote, "notes">("/api/v1/notes/tree?limit=2000", "notes", 1);
			if (ticket === latest.current.notes) setTreeNotes(mergeNavigation(rows, noteChanges.current));
		} catch (cause) {
			if (ticket === latest.current.notes) onError(errorText(cause, "Notes could not be loaded."));
		}
	}, [onError]);
	const reloadNotes = useCallback(async () => {
		await Promise.all([reloadTree(), reloadTags()]);
	}, [reloadTree, reloadTags]);
	const reload = useCallback(async () => {
		await Promise.all([reloadFolders(), reloadNotes()]);
	}, [reloadFolders, reloadNotes]);
	const patchTreeNote = useCallback((id: string, patch: Partial<TreeNote>) => {
		setTreeNotes((current) =>
			current.map((note) => {
				if (note.id !== id) return note;
				const next = { ...note, ...patch };
				noteChanges.current.set(id, next);
				return next;
			}),
		);
	}, []);
	const addTreeNote = useCallback((note: TreeNote) => {
		noteChanges.current.set(note.id, note);
		setTreeNotes((current) => [...current.filter((row) => row.id !== note.id), note]);
	}, []);
	const upsertFolder = useCallback((folder: FolderSummary) => {
		folderChanges.current.set(folder.id, folder);
		setFolders((current) =>
			[...current.filter((row) => row.id !== folder.id), folder].sort((a, b) => a.name.localeCompare(b.name)),
		);
	}, []);
	const removeFolder = useCallback((id: string) => {
		folderChanges.current.set(id, null);
		setFolders((current) => current.filter((row) => row.id !== id));
	}, []);
	const adjustFolderCount = useCallback((id: string | null, delta: number) => {
		if (!id) return;
		setFolders((current) =>
			current.map((folder) => {
				if (folder.id !== id) return folder;
				const next = { ...folder, _count: { notes: Math.max(0, (folder._count?.notes ?? 0) + delta) } };
				folderChanges.current.set(id, next);
				return next;
			}),
		);
	}, []);
	useEffect(() => {
		void reload();
	}, [reload]);
	useEffect(() => {
		const refresh = () => void reloadNotes();
		const saved = (event: Event) => {
			const { note, fields } = (
				event as CustomEvent<{ note: NoteDetail; fields: Partial<NoteDraft> & { created?: boolean } }>
			).detail;
			// Notes shared with the user live in the "Shared" section only.
			if (!isOwnNote(note)) return;
			if (fields.created) adjustFolderCount(note.folderId, 1);
			if (fields.archived !== undefined) {
				adjustFolderCount(note.folderId, fields.archived ? -1 : 1);
				if (fields.archived) {
					noteChanges.current.set(note.id, null);
					setTreeNotes((current) => current.filter((row) => row.id !== note.id));
				} else
					addTreeNote({
						id: note.id,
						title: note.title.trim() || "Untitled note",
						folderId: note.folderId,
						isPinned: note.isPinned,
					});
				void reloadTags();
			} else {
				if (fields.title !== undefined || fields.isPinned !== undefined)
					addTreeNote({
						id: note.id,
						title: note.title.trim() || "Untitled note",
						folderId: note.folderId,
						isPinned: note.isPinned,
					});
				if (fields.tags !== undefined) void reloadTags();
			}
		};
		const moved = (event: Event) => {
			const detail = (
				event as CustomEvent<{ folderId?: string | null; previousFolderId?: string | null } | undefined>
			).detail;
			if (
				detail?.folderId !== undefined &&
				detail.previousFolderId !== undefined &&
				detail.folderId !== detail.previousFolderId
			) {
				adjustFolderCount(detail.previousFolderId, -1);
				adjustFolderCount(detail.folderId, 1);
			}
		};
		window.addEventListener("palace:notes-changed", moved);
		window.addEventListener("palace:navigation-changed", refresh);
		window.addEventListener("palace:note-saved", saved);
		return () => {
			window.removeEventListener("palace:notes-changed", moved);
			window.removeEventListener("palace:navigation-changed", refresh);
			window.removeEventListener("palace:note-saved", saved);
		};
	}, [reloadNotes, reloadTags, addTreeNote, adjustFolderCount]);
	return {
		folders,
		tags,
		treeNotes,
		reload,
		reloadFolders,
		reloadNotes,
		patchTreeNote,
		addTreeNote,
		upsertFolder,
		removeFolder,
	};
}
