"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorText } from "@/lib/api-client";
import { isOwnNote, type NoteDetail, type SharedWithMe } from "@/lib/client-types";
import type { NoteDraft } from "@/lib/note-store";

const EMPTY: SharedWithMe = { roots: [], folders: [], notes: [] };
/** Window focus refreshes at most this often. */
const FOCUS_REFRESH_MS = 15_000;

/** Notes and folders other people shared with the signed-in user (`GET /api/v1/shared`). */
export function useShared(pathname: string) {
	const [shared, setShared] = useState<SharedWithMe>(EMPTY);
	const [error, setError] = useState("");
	const latest = useRef(0);
	const loadedAt = useRef(0);

	const reload = useCallback(async () => {
		const ticket = ++latest.current;
		loadedAt.current = Date.now();
		try {
			const data = await api<SharedWithMe>("/api/v1/shared");
			if (ticket !== latest.current) return;
			setShared({ roots: data.roots ?? [], folders: data.folders ?? [], notes: data.notes ?? [] });
			setError("");
		} catch (cause) {
			if (ticket === latest.current) setError(errorText(cause, "Shared items could not be loaded."));
		}
	}, []);

	useEffect(() => {
		void reload();
	}, [reload]);

	// Shares appear without notifications, so look again when the user comes back or moves around.
	useEffect(() => {
		if (Date.now() - loadedAt.current >= FOCUS_REFRESH_MS) void reload();
	}, [pathname, reload]);

	useEffect(() => {
		const focus = () => {
			if (Date.now() - loadedAt.current >= FOCUS_REFRESH_MS) void reload();
		};
		const changed = () => void reload();
		// Title edits of shared notes show up immediately, without a request.
		const saved = (event: Event) => {
			const { note, fields } = (event as CustomEvent<{ note: NoteDetail; fields: Partial<NoteDraft> }>).detail;
			if (isOwnNote(note) || fields.title === undefined) return;
			const title = note.title.trim() || "Untitled note";
			setShared((current) =>
				current.notes.some((row) => row.id === note.id && row.title !== title)
					? { ...current, notes: current.notes.map((row) => (row.id === note.id ? { ...row, title } : row)) }
					: current,
			);
		};
		window.addEventListener("focus", focus);
		window.addEventListener("palace:shared-changed", changed);
		window.addEventListener("palace:note-saved", saved);
		return () => {
			window.removeEventListener("focus", focus);
			window.removeEventListener("palace:shared-changed", changed);
			window.removeEventListener("palace:note-saved", saved);
		};
	}, [reload]);

	return { shared, error, reload };
}
