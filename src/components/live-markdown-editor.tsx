"use client";

import { selectionWrapping } from "@/lib/live-preview/selection-wrapping";
import { useEffect, useMemo, useRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap, placeholder as placeholderExtension } from "@codemirror/view";
import { convertWikilinks } from "@/components/markdown-preview";
import { MarkdownCode } from "@/components/markdown-code";
import { handleCodeCopy, preventCodeCopyFocus } from "@/lib/copy-code";
import { remarkCodeCopy } from "@/lib/remark-code-copy";
import { normalizeHref } from "@/lib/urls";
import type { NoteDetail } from "@/lib/client-types";
import {
	blockRenderer,
	linkClickHandler,
	livePreviewField,
	livePreviewKeymap,
	livePreviewTheme,
	type BlockRenderer,
	type LinkOpener,
} from "@/lib/live-preview/extension";
import { useRouter } from "next/navigation";
import { api, requestOpenNote } from "@/lib/api-client";

/** Exact (trimmed) title match, mirroring how the server resolves wikilinks. */
async function findNoteIdByTitle(title: string): Promise<string | null> {
	try {
		const { results } = await api<{ results: Array<{ id: string; title: string }> }>(
			`/api/v1/search?q=${encodeURIComponent(title)}&limit=50`,
		);
		return results.find((note) => note.title.trim() === title)?.id ?? null;
	} catch {
		return null;
	}
}

interface LiveMarkdownEditorProps {
	value: string;
	onChange: (value: string) => void;
	wikilinks: NoteDetail["wikilinks"];
	placeholder: string;
	maxLength: number;
	label: string;
	/**
	 * Look up wikilinks typed since the last save by title. Off for notes shared with the user: their links
	 * resolve against the owner's notes, which the user's own search cannot see.
	 */
	lookupUnsavedLinks?: boolean;
}

export function LiveMarkdownEditor({
	value,
	onChange,
	wikilinks,
	placeholder,
	maxLength,
	label,
	lookupUnsavedLinks = true,
}: LiveMarkdownEditorProps) {
	const host = useRef<HTMLDivElement>(null);
	const viewRef = useRef<EditorView | null>(null);
	const onChangeRef = useRef(onChange);
	const rendererCompartment = useRef(new Compartment());
	const initialValue = useRef(value);
	const rendererRef = useRef<BlockRenderer | null>(null);

	const router = useRouter();
	const openLinkRef = useRef<LinkOpener>(() => false);

	useEffect(() => {
		onChangeRef.current = onChange;
		const openNote = (id: string) => {
			requestOpenNote(id);
			router.push(`/notes/${encodeURIComponent(id)}`);
		};
		openLinkRef.current = (target) => {
			if (target.kind === "note") {
				openNote(target.id);
				return true;
			}
			if (target.kind === "wiki") {
				if (!target.title) return false;
				const known = wikilinks.find((l) => l.rawTargetTitle === target.title)?.targetNoteId;
				if (known) openNote(known);
				// Links typed since the last save are not resolved yet: look the title up.
				else if (lookupUnsavedLinks)
					void findNoteIdByTitle(target.title).then((id) => {
						if (id) openNote(id);
					});
				return true;
			}
			const href = normalizeHref(target.href);
			if (!href) return false;
			window.open(href, "_blank", "noopener,noreferrer");
			return true;
		};
	});

	const renderer = useMemo<BlockRenderer>(
		() => (container, source) => {
			container.innerHTML = renderToStaticMarkup(
				<ReactMarkdown
					remarkPlugins={[remarkGfm, remarkCodeCopy]}
					components={{
						code: ({ node, ...props }) => (
							<MarkdownCode {...props} copyable={node?.properties["data-copyable"] === true} />
						),
						a: ({ href, children }) => (
							<a
								className="cm-rendered-link"
								href={href ? (normalizeHref(href) ?? undefined) : undefined}
							>
								{children}
							</a>
						),
					}}
				>
					{convertWikilinks(source, wikilinks)}
				</ReactMarkdown>,
			);
			container.addEventListener("pointerdown", preventCodeCopyFocus);
			container.addEventListener("mousedown", preventCodeCopyFocus);
			container.addEventListener("click", handleCodeCopy);
			return () => {
				container.removeEventListener("pointerdown", preventCodeCopyFocus);
				container.removeEventListener("mousedown", preventCodeCopyFocus);
				container.removeEventListener("click", handleCodeCopy);
			};
		},
		[wikilinks],
	);

	useEffect(() => {
		rendererRef.current = renderer;
	});

	useEffect(() => {
		const view = new EditorView({
			parent: host.current!,
			state: EditorState.create({
				doc: initialValue.current,
				extensions: [
					history(),
					selectionWrapping,
					keymap.of([...defaultKeymap, ...historyKeymap]),
					markdown({ base: markdownLanguage }),
					EditorView.lineWrapping,
					placeholderExtension(placeholder),
					EditorView.contentAttributes.of({ "aria-label": label, "aria-multiline": "true" }),
					EditorState.transactionFilter.of((tr) => (tr.newDoc.length > maxLength ? [] : tr)),
					rendererCompartment.current.of(blockRenderer.of(rendererRef.current ?? (() => () => {}))),
					livePreviewField,
					livePreviewKeymap,
					linkClickHandler((target) => openLinkRef.current(target)),
					livePreviewTheme,
					EditorView.updateListener.of((update) => {
						if (update.docChanged) onChangeRef.current(update.state.doc.toString());
					}),
				],
			}),
		});
		viewRef.current = view;
		return () => {
			view.destroy();
			viewRef.current = null;
		};
	}, [placeholder, label, maxLength]);

	useEffect(() => {
		viewRef.current?.dispatch({ effects: rendererCompartment.current.reconfigure(blockRenderer.of(renderer)) });
	}, [renderer]);

	// Only external changes (e.g. a reloaded note) touch the document; user edits already match.
	useEffect(() => {
		const view = viewRef.current;
		if (view && view.state.doc.toString() !== value) {
			view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
		}
	}, [value]);

	return <div className="markdown-editor" ref={host} />;
}
