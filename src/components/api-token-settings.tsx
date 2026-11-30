"use client";

import { useEffect, useState } from "react";
import { api, errorText } from "@/lib/api-client";

interface Token {
	id: string;
	name: string;
	displayHint: string;
	scopes: string[];
	createdAt: string;
	expiresAt: string | null;
	lastUsedAt: string | null;
	revokedAt: string | null;
}

const EXPIRY_OPTIONS = [
	{ label: "30 days", value: 30 },
	{ label: "90 days", value: 90 },
	{ label: "1 year", value: 365 },
	{ label: "Never", value: null },
] as const;

function formatDate(value: string | null, fallback: string) {
	return value ? new Date(value).toLocaleDateString() : fallback;
}

function tokenStatus(token: Token) {
	if (token.revokedAt) return "Revoked";
	if (token.expiresAt && new Date(token.expiresAt) <= new Date()) return "Expired";
	return null;
}

export function ApiTokenSettings() {
	const [tokens, setTokens] = useState<Token[]>([]);
	const [name, setName] = useState("");
	const [write, setWrite] = useState(false);
	const [expiry, setExpiry] = useState<number | null>(90);
	const [secret, setSecret] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		void api<{ tokens: Token[] }>("/api/v1/tokens")
			.then(({ tokens }) => setTokens(tokens))
			.catch((cause) => setError(errorText(cause, "Tokens could not be loaded.")));
	}, []);

	async function create(event: React.FormEvent) {
		event.preventDefault();
		setBusy(true);
		setError("");
		setSecret("");
		try {
			const { token, ...metadata } = await api<Token & { token: string }>("/api/v1/tokens", {
				method: "POST",
				body: { name, scopes: write ? ["read", "write"] : ["read"], expiresInDays: expiry },
			});
			setTokens((rows) => [metadata, ...rows]);
			setSecret(token);
			setName("");
		} catch (cause) {
			setError(errorText(cause, "The token could not be created."));
		} finally {
			setBusy(false);
		}
	}

	async function revoke(id: string) {
		setBusy(true);
		setError("");
		try {
			const revoked = await api<Token>(`/api/v1/tokens/${encodeURIComponent(id)}`, { method: "DELETE" });
			setTokens((rows) => rows.map((row) => (row.id === id ? revoked : row)));
		} catch (cause) {
			setError(errorText(cause, "The token could not be revoked."));
		} finally {
			setBusy(false);
		}
	}

	return (
		<div className="content-wrap">
			<h1 className="page-title">API access</h1>
			<p className="page-subtitle">
				Personal access tokens let scripts and AI agents (via the MCP server at <code>/api/v1/mcp</code>) use
				your notes. Tokens can read, and optionally create and edit, notes and folders. They can never
				permanently delete anything.
			</p>
			{error && (
				<p className="message-error" role="alert">
					{error}
				</p>
			)}
			{secret && (
				<section role="status">
					<p>Copy this token now. It is shown only once; store it somewhere private.</p>
					<pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{secret}</pre>
					<button className="text-button" onClick={() => setSecret("")}>
						I have copied it
					</button>
				</section>
			)}
			<form onSubmit={create} style={{ display: "grid", gap: 12, maxWidth: 420, margin: "18px 0" }}>
				<label className="modal-field">
					<span>Token name</span>
					<input
						required
						maxLength={80}
						value={name}
						onChange={(event) => setName(event.target.value)}
						placeholder="Claude Code on laptop"
					/>
				</label>
				<label className="modal-field">
					<span>Expires</span>
					<select
						value={expiry ?? "never"}
						onChange={(event) =>
							setExpiry(event.target.value === "never" ? null : Number(event.target.value))
						}
					>
						{EXPIRY_OPTIONS.map((option) => (
							<option key={option.label} value={option.value ?? "never"}>
								{option.label}
							</option>
						))}
					</select>
				</label>
				<label>
					<input type="checkbox" checked={write} onChange={(event) => setWrite(event.target.checked)} /> Allow
					creating and editing notes and folders (write)
				</label>
				<button className="primary-button" disabled={busy}>
					Create token
				</button>
			</form>
			<h2>Your tokens</h2>
			{tokens.length === 0 && <p className="muted-text">No tokens yet.</p>}
			<ul style={{ display: "grid", gap: 8, padding: 0, listStyle: "none" }}>
				{tokens.map((token) => {
					const status = tokenStatus(token);
					return (
						<li key={token.id}>
							<strong>{token.name}</strong> <code>{token.displayHint}…</code> · {token.scopes.join(", ")}{" "}
							· expires {formatDate(token.expiresAt, "never")} · last used{" "}
							{formatDate(token.lastUsedAt, "never")}{" "}
							{status ? (
								`· ${status}`
							) : (
								<button className="text-button" disabled={busy} onClick={() => void revoke(token.id)}>
									Revoke
								</button>
							)}
						</li>
					);
				})}
			</ul>
		</div>
	);
}
