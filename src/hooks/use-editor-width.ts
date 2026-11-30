"use client";

import { useCallback, useSyncExternalStore } from "react";

/** Device-local preference (not synced across devices), shared by every note. */
export const EDITOR_WIDTH_KEY = "palace:editor-width";
const CHANGE_EVENT = "palace:editor-width-changed";

export type EditorWidth = "wide" | "narrow";

/** Fallback when localStorage is unavailable (privacy mode, blocked storage). */
let memoryWidth: EditorWidth = "wide";

/** Wide unless the user explicitly chose narrow; unknown or missing values fall back to wide. */
export function parseEditorWidth(value: string | null): EditorWidth {
	return value === "narrow" ? "narrow" : "wide";
}

function readWidth(): EditorWidth {
	try {
		return parseEditorWidth(window.localStorage.getItem(EDITOR_WIDTH_KEY));
	} catch {
		return memoryWidth;
	}
}

function subscribe(onChange: () => void) {
	const onStorage = (event: StorageEvent) => {
		if (event.key === EDITOR_WIDTH_KEY) onChange();
	};
	window.addEventListener("storage", onStorage); // other tabs
	window.addEventListener(CHANGE_EVENT, onChange); // this tab
	return () => {
		window.removeEventListener("storage", onStorage);
		window.removeEventListener(CHANGE_EVENT, onChange);
	};
}

export function useEditorWidth() {
	const width = useSyncExternalStore(subscribe, readWidth, () => "wide" as const);
	const setWidth = useCallback((next: EditorWidth) => {
		memoryWidth = next;
		try {
			window.localStorage.setItem(EDITOR_WIDTH_KEY, next);
		} catch {
			// Not persisted; memoryWidth keeps it for this page session.
		}
		window.dispatchEvent(new Event(CHANGE_EVENT));
	}, []);
	return [width, setWidth] as const;
}
