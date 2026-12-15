"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, api, errorText } from "@/lib/api-client";
import type { ShareEntry, SharePermission } from "@/lib/client-types";

export interface ShareTarget {
	kind: "note" | "folder";
	id: string;
	name: string;
}

interface ShareDialogProps {
	target: ShareTarget;
	onClose: () => void;
	/** Called whenever the item gains its first or loses its last share. */
	onSharedChange: (isShared: boolean) => void;
}

const PERMISSION_LABELS: Record<SharePermission, string> = { view: "Can view", edit: "Can edit" };

function shareErrorText(cause: unknown, fallback: string): string {
	if (cause instanceof ApiError && cause.status === 429 && cause.message === fallback)
		return "Too many lookups. Wait a moment, then try again.";
	return errorText(cause, fallback);
}

/** Owner view of who can see a note or folder: add people by email, change their permission, or remove them. */
export function ShareDialog({ target, onClose, onSharedChange }: ShareDialogProps) {
	const dialogRef = useRef<HTMLDialogElement>(null);
	const emailRef = useRef<HTMLInputElement>(null);
	const [shares, setShares] = useState<ShareEntry[] | null>(null);
	const [email, setEmail] = useState("");
	const [permission, setPermission] = useState<SharePermission>("view");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(new Set());
	const reported = useRef<boolean | null>(null);
	const onSharedChangeRef = useRef(onSharedChange);
	useEffect(() => {
		onSharedChangeRef.current = onSharedChange;
	});
	const query = `${target.kind === "note" ? "noteId" : "folderId"}=${encodeURIComponent(target.id)}`;

	useEffect(() => {
		const dialog = dialogRef.current;
		if (dialog && !dialog.open) dialog.showModal();
		emailRef.current?.focus();
	}, []);

	useEffect(() => {
		let live = true;
		api<{ shares: ShareEntry[] }>(`/api/v1/shares?${query}`)
			.then(({ shares }) => {
				if (!live) return;
				setShares(shares);
				// Also corrects a stale sidebar indicator.
				reported.current = shares.length > 0;
				onSharedChangeRef.current(shares.length > 0);
			})
			.catch((cause: unknown) => {
				if (!live) return;
				setShares([]);
				setError(errorText(cause, "The people this is shared with could not be loaded."));
			});
		return () => {
			live = false;
		};
	}, [query]);

	function apply(next: ShareEntry[]) {
		setShares(next);
		const isShared = next.length > 0;
		if (reported.current !== isShared) {
			reported.current = isShared;
			onSharedChange(isShared);
		}
	}

	function setPending(id: string, pending: boolean) {
		setPendingIds((current) => {
			const next = new Set(current);
			if (pending) next.add(id);
			else next.delete(id);
			return next;
		});
	}

	async function share(event: FormEvent) {
		event.preventDefault();
		const address = email.trim();
		if (busy || !address) return;
		setBusy(true);
		setError("");
		try {
			const { share } = await api<{ share: ShareEntry }>("/api/v1/shares", {
				method: "POST",
				body: { [target.kind === "note" ? "noteId" : "folderId"]: target.id, email: address, permission },
				fallback: "This could not be shared.",
			});
			const current = shares ?? [];
			apply(
				current.some((row) => row.id === share.id)
					? current.map((row) => (row.id === share.id ? share : row))
					: [...current, share],
			);
			setEmail("");
			emailRef.current?.focus();
		} catch (cause) {
			setError(shareErrorText(cause, "This could not be shared."));
		} finally {
			setBusy(false);
		}
	}

	async function changePermission(entry: ShareEntry, next: SharePermission) {
		if (next === entry.permission) return;
		setError("");
		setPending(entry.id, true);
		try {
			const { share } = await api<{ share: ShareEntry }>(`/api/v1/shares/${encodeURIComponent(entry.id)}`, {
				method: "PATCH",
				body: { permission: next },
			});
			setShares((current) => current?.map((row) => (row.id === entry.id ? { ...row, ...share } : row)) ?? null);
		} catch (cause) {
			setError(errorText(cause, "The permission could not be changed."));
		} finally {
			setPending(entry.id, false);
		}
	}

	async function remove(entry: ShareEntry) {
		setError("");
		setPending(entry.id, true);
		try {
			await api(`/api/v1/shares/${encodeURIComponent(entry.id)}`, { method: "DELETE" });
			apply((shares ?? []).filter((row) => row.id !== entry.id));
		} catch (cause) {
			setError(errorText(cause, `${entry.recipient.email} could not be removed.`));
		} finally {
			setPending(entry.id, false);
		}
	}

	return (
		<dialog
			ref={dialogRef}
			className="modal share-dialog"
			aria-labelledby="share-dialog-title"
			aria-describedby="share-dialog-description"
			onCancel={(event) => {
				event.preventDefault();
				onClose();
			}}
			onMouseDown={(event) => {
				if (event.target === dialogRef.current) onClose();
			}}
		>
			<div className="modal-body">
				<h2 id="share-dialog-title" className="modal-title">
					Share “{target.name}”
				</h2>
				<p id="share-dialog-description" className="modal-description">
					{target.kind === "folder"
						? "People you add can open this folder, its subfolders and notes, including ones added later."
						: "People you add can open this note from their Shared section."}
				</p>
				<form className="share-form" onSubmit={share}>
					<label className="modal-field share-email">
						<span>Email</span>
						<input
							ref={emailRef}
							type="email"
							value={email}
							onChange={(event) => setEmail(event.target.value)}
							placeholder="name@example.com"
							autoComplete="off"
							spellCheck={false}
							maxLength={254}
							required
						/>
					</label>
					<label className="modal-field">
						<span>Permission</span>
						<select
							value={permission}
							onChange={(event) => setPermission(event.target.value as SharePermission)}
						>
							<option value="view">{PERMISSION_LABELS.view}</option>
							<option value="edit">{PERMISSION_LABELS.edit}</option>
						</select>
					</label>
					<button type="submit" className="primary-button" disabled={busy || !email.trim()}>
						{busy ? "Sharing…" : "Share"}
					</button>
				</form>
				{error && (
					<p className="message-error" role="alert">
						{error}
					</p>
				)}
				<section className="share-people" aria-labelledby="share-people-title">
					<h3 id="share-people-title" className="list-section-title">
						Shared with
					</h3>
					{shares === null ? (
						<p className="muted-text">Loading…</p>
					) : shares.length === 0 ? (
						<p className="muted-text">Not shared with anyone yet.</p>
					) : (
						<ul className="share-list">
							{shares.map((entry) => (
								<li key={entry.id} className="share-row">
									<span className="share-person" title={entry.recipient.email}>
										{entry.recipient.name && (
											<span className="share-person-name">{entry.recipient.name}</span>
										)}
										<span className="share-person-email">{entry.recipient.email}</span>
									</span>
									<select
										className="share-permission"
										aria-label={`Permission for ${entry.recipient.email}`}
										value={entry.permission}
										disabled={pendingIds.has(entry.id)}
										onChange={(event) =>
											void changePermission(entry, event.target.value as SharePermission)
										}
									>
										<option value="view">{PERMISSION_LABELS.view}</option>
										<option value="edit">{PERMISSION_LABELS.edit}</option>
									</select>
									<button
										type="button"
										className="tiny-action share-remove"
										aria-label={`Stop sharing with ${entry.recipient.email}`}
										title="Remove"
										disabled={pendingIds.has(entry.id)}
										onClick={() => void remove(entry)}
									>
										×
									</button>
								</li>
							))}
						</ul>
					)}
				</section>
				<div className="modal-actions">
					<button type="button" className="text-button" onClick={onClose}>
						Done
					</button>
				</div>
			</div>
		</dialog>
	);
}
