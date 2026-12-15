"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type CSSProperties, type MouseEvent } from "react";
import { ContextMenu, type MenuItem } from "@/components/context-menu";
import { ChevronIcon, FolderIcon, NotesIcon } from "@/components/icons";
import { Modal } from "@/components/modal";
import { useNoteStore } from "@/components/note-store-context";
import { api, errorText, notifySharedChanged, requestOpenNote } from "@/lib/api-client";
import type { NoteDetail, SharedNote, SharedRoot, SharedWithMe, ShareUser } from "@/lib/client-types";
import { folderPath } from "@/lib/folder-tree";
import { buildSharedTree, type SharedFolderNode, type SharedTopItem } from "@/lib/shared-tree";

interface SharedTreeProps {
	shared: SharedWithMe;
	error: string;
	activeNoteId: string | null;
	onError: (message: string) => void;
	/** Closes the mobile drawer after opening a note it did not open through a link. */
	onCloseDrawer: () => void;
	/** Lets the sidebar stay expanded while a menu is open. */
	onMenuOpenChange: (open: boolean) => void;
}

type MenuTarget =
	| { kind: "folder"; folder: SharedFolderNode; owner: ShareUser | null; share?: SharedRoot }
	| { kind: "note"; note: SharedNote; share?: SharedRoot };

const ownerLabel = (owner: ShareUser) => owner.name?.trim() || owner.email;

/** The sidebar's "Shared" section: notes and folders other people shared with the signed-in user. */
export function SharedTree({ shared, error, activeNoteId, onError, onCloseDrawer, onMenuOpenChange }: SharedTreeProps) {
	const store = useNoteStore();
	const router = useRouter();
	const [openOverrides, setOpenOverrides] = useState<Record<string, boolean>>({});
	const [menu, setMenu] = useState<{ target: MenuTarget; anchor: DOMRect } | null>(null);
	const [removing, setRemoving] = useState<{ share: SharedRoot; name: string } | null>(null);
	const [removeError, setRemoveError] = useState("");
	const [creatingIn, setCreatingIn] = useState<string | null>(null);

	const tree = useMemo(() => buildSharedTree(shared), [shared]);
	const openByDefault = useMemo(() => {
		const folderId = shared.notes.find((note) => note.id === activeNoteId)?.folderId ?? null;
		return new Set(folderPath(shared.folders, folderId).map((folder) => folder.id));
	}, [shared, activeNoteId]);
	const isOpen = (id: string) => openOverrides[id] ?? openByDefault.has(id);
	const setOpen = (id: string, open: boolean) => setOpenOverrides((current) => ({ ...current, [id]: open }));

	useEffect(() => {
		onMenuOpenChange(menu !== null);
	}, [menu, onMenuOpenChange]);

	if (tree.length === 0 && !error) return null;

	function openMenu(target: MenuTarget, anchor: DOMRect) {
		if (menuItems(target).length) setMenu({ target, anchor });
	}

	function contextMenu(event: MouseEvent, target: MenuTarget) {
		if (!menuItems(target).length) return;
		event.preventDefault();
		openMenu(target, new DOMRect(event.clientX, event.clientY, 0, 0));
	}

	function menuItems(target: MenuTarget): MenuItem[] {
		const items: MenuItem[] = [];
		if (target.kind === "folder" && target.folder.permission === "edit")
			items.push({ label: "New note", onSelect: () => void createNote(target.folder, target.owner) });
		const share = target.share;
		if (share)
			items.push({
				label: "Remove from shared",
				danger: true,
				onSelect: () =>
					setRemoving({
						share,
						name:
							target.kind === "folder" ? target.folder.name : target.note.title.trim() || "Untitled note",
					}),
			});
		return items;
	}

	async function createNote(folder: SharedFolderNode, owner: ShareUser | null) {
		if (creatingIn) return;
		setCreatingIn(folder.id);
		try {
			const created = await api<NoteDetail>("/api/v1/notes", {
				method: "POST",
				body: { id: crypto.randomUUID(), folderId: folder.id },
				fallback: "The note could not be created.",
			});
			// The note belongs to the folder owner; keep it out of the user's own lists even if `access` is missing.
			store.seed(
				created.access || !owner
					? created
					: { ...created, access: { role: "edit", owner }, folderId: created.folderId ?? folder.id },
			);
			setOpen(folder.id, true);
			notifySharedChanged();
			onCloseDrawer();
			requestOpenNote(created.id);
			router.push(`/notes/${created.id}`);
		} catch (cause) {
			onError(errorText(cause, "The note could not be created."));
		} finally {
			setCreatingIn(null);
		}
	}

	async function removeShare() {
		if (!removing) return;
		const { share } = removing;
		try {
			await api(`/api/v1/shares/${encodeURIComponent(share.shareId)}`, { method: "DELETE" });
		} catch (cause) {
			setRemoveError(errorText(cause, "This could not be removed from Shared."));
			return;
		}
		setRemoving(null);
		setRemoveError("");
		notifySharedChanged();
		// Forget notes opened through this share; the one on screen is closed.
		const item = tree.find((top) => top.share?.shareId === share.shareId);
		const noteIds = item ? noteIdsIn(item) : [];
		if (activeNoteId && noteIds.includes(activeNoteId)) router.push("/");
		for (const id of noteIds) {
			const entry = store.get(id);
			if (entry && entry.note.access && entry.note.access.role !== "owner") store.remove(id);
		}
	}

	function renderNote(note: SharedNote, depth: number, share?: SharedRoot) {
		const target: MenuTarget = { kind: "note", note, share };
		const hasMenu = menuItems(target).length > 0;
		const title = note.title.trim() || "Untitled note";
		return (
			<div
				key={note.id}
				className={`folder-row tree-note-row${depth >= 0 ? " nested" : ""}${menu?.target.kind === "note" && menu.target.note.id === note.id ? " menu-open" : ""}`}
				style={{ "--depth": depth } as CSSProperties}
				onContextMenu={(event) => contextMenu(event, target)}
			>
				<Link
					className={`nav-link tree-note${activeNoteId === note.id ? " active" : ""}`}
					href={`/notes/${note.id}`}
					title={share ? `${title} · shared by ${share.owner.email}` : undefined}
					onMouseEnter={() => store.prefetch(note.id)}
					onFocus={() => store.prefetch(note.id)}
					onNavigate={() => requestOpenNote(note.id)}
				>
					<span className="nav-icon">
						<NotesIcon size={depth >= 0 ? 14 : undefined} />
					</span>
					<span className="nav-label shared-label">
						<span className="shared-name">{title}</span>
						{share && <span className="shared-owner">{ownerLabel(share.owner)}</span>}
					</span>
				</Link>
				{hasMenu && (
					<div className="folder-tools">
						<button
							className="tiny-action"
							aria-label={`Options for shared note ${title}`}
							aria-haspopup="menu"
							title="Note options"
							onClick={(event) => openMenu(target, event.currentTarget.getBoundingClientRect())}
						>
							···
						</button>
					</div>
				)}
			</div>
		);
	}

	function renderFolder(node: SharedFolderNode, depth: number, owner: ShareUser | null, share?: SharedRoot) {
		const open = isOpen(node.id);
		const expandable = node.children.length > 0 || node.notes.length > 0;
		const target: MenuTarget = { kind: "folder", folder: node, owner, share };
		const hasMenu = menuItems(target).length > 0;
		const toggle = () => expandable && setOpen(node.id, !open);
		return (
			<div key={node.id}>
				<div
					className={`folder-row${depth > 0 ? " nested" : ""}${menu?.target.kind === "folder" && menu.target.folder.id === node.id ? " menu-open" : ""}`}
					style={{ "--depth": depth } as CSSProperties}
					onContextMenu={(event) => contextMenu(event, target)}
				>
					{/* Decorative: the row button below is the keyboard and screen reader control. */}
					<span
						className={`tree-toggle${expandable ? "" : " empty"}${open && expandable ? " open" : ""}`}
						aria-hidden="true"
						onClick={toggle}
					>
						<ChevronIcon size={13} />
					</span>
					<button
						type="button"
						className="nav-link shared-folder-button"
						aria-expanded={expandable ? open : undefined}
						title={share ? `${node.name} · shared by ${share.owner.email}` : undefined}
						onClick={toggle}
					>
						<span className="nav-icon">
							<FolderIcon />
						</span>
						<span className="nav-label shared-label">
							<span className="shared-name">{node.name}</span>
							{share && <span className="shared-owner">{ownerLabel(share.owner)}</span>}
						</span>
					</button>
					{hasMenu && (
						<div className="folder-tools">
							<button
								className="tiny-action"
								aria-label={`Options for shared folder ${node.name}`}
								aria-haspopup="menu"
								title="Folder options"
								disabled={creatingIn === node.id}
								onClick={(event) => openMenu(target, event.currentTarget.getBoundingClientRect())}
							>
								···
							</button>
						</div>
					)}
				</div>
				{open && (
					<>
						{node.children.map((child) => renderFolder(child, depth + 1, owner))}
						{node.notes.map((note) => renderNote(note, depth))}
					</>
				)}
			</div>
		);
	}

	return (
		<>
			<div className="shared-tree">
				<div className="nav-section nav-section-shared">
					<span className="nav-label">Shared</span>
				</div>
				<nav className="nav-list" aria-label="Shared with you">
					{tree.map((item) =>
						item.kind === "folder"
							? renderFolder(item.folder, 0, item.share?.owner ?? null, item.share)
							: renderNote(item.note, -1, item.share),
					)}
					{error && <span className="muted-text folder-empty">{error}</span>}
				</nav>
			</div>
			{menu && <ContextMenu anchor={menu.anchor} onClose={() => setMenu(null)} items={menuItems(menu.target)} />}
			{removing && (
				<Modal
					title="Remove from Shared?"
					description={`“${removing.name}” will disappear from your Shared section. ${removing.share.owner.email} can share it with you again.`}
					errorMessage={removeError}
					confirmLabel="Remove"
					danger
					onConfirm={removeShare}
					onClose={() => {
						setRemoving(null);
						setRemoveError("");
					}}
				/>
			)}
		</>
	);
}

function noteIdsIn(item: SharedTopItem): string[] {
	if (item.kind === "note") return [item.note.id];
	const ids: string[] = [];
	const stack = [item.folder];
	while (stack.length) {
		const folder = stack.pop()!;
		ids.push(...folder.notes.map((note) => note.id));
		stack.push(...folder.children);
	}
	return ids;
}
