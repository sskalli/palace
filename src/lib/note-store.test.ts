import { afterEach, describe, expect, it, vi } from "vitest";
import { EDIT_CONFLICT_MESSAGE, NoteStore } from "./note-store";
import { ApiError } from "./api-client";
import type { NoteDetail } from "./client-types";

const note = (id = "a"): NoteDetail => ({
	id,
	title: "Title",
	contentMarkdown: "Body",
	createdAt: "",
	updatedAt: "",
	folderId: null,
	folder: null,
	tags: [],
	wikilinks: [],
	backlinks: [],
	isPinned: false,
	archivedAt: null,
});
const deferred = <T>() => {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
};
afterEach(() => vi.useRealTimers());
describe("workspace note cache and save queue", () => {
	it("deduplicates prefetch and opening, then retains the result", async () => {
		const result = deferred<NoteDetail>();
		const request = vi.fn((_url: string) => result.promise);
		const store = new NoteStore("user", request as never);
		const first = store.load("a");
		const second = store.load("a");
		expect(request).toHaveBeenCalledTimes(1);
		result.resolve(note());
		await Promise.all([first, second]);
		await store.load("a");
		expect(request.mock.calls.filter(([url]) => url === "/api/v1/notes/a")).toHaveLength(1);
		store.dispose();
	});
	it("sends only changed fields and saves newer edits after the in-flight revision", async () => {
		const first = deferred<Partial<NoteDetail>>();
		const request = vi
			.fn()
			.mockImplementationOnce(() => first.promise)
			.mockResolvedValue({ updatedAt: "saved" });
		const store = new NoteStore("user", request as never);
		store.seed(note());
		store.update("a", { title: "First" });
		const saving = store.flush("a");
		store.update("a", { title: "Second", contentMarkdown: "New body" });
		first.resolve({ title: "First" });
		await saving;
		expect(request.mock.calls[0][1].body).toEqual({ title: "First" });
		expect(request.mock.calls[1][1].body).toEqual({ title: "Second", contentMarkdown: "New body" });
		expect(store.get("a")?.draft.title).toBe("Second");
		expect(store.get("a")?.saveState).toBe("saved");
		store.dispose();
	});
	it("keeps a failed draft and retries without replacing it with background data", async () => {
		const request = vi.fn().mockRejectedValueOnce(new Error("Offline")).mockResolvedValue({ updatedAt: "saved" });
		const store = new NoteStore("user", request as never);
		store.seed(note());
		store.update("a", { contentMarkdown: "Keep me" });
		await store.flush("a");
		await store.load("a", true);
		expect(request).toHaveBeenCalledTimes(1);
		expect(store.get("a")?.saveState).toBe("failed");
		await store.flush("a");
		expect(store.get("a")?.draft.contentMarkdown).toBe("Keep me");
		expect(store.get("a")?.saveState).toBe("saved");
		store.dispose();
	});
	it("does not overwrite edits with a stale detail response", async () => {
		const result = deferred<NoteDetail>();
		const store = new NoteStore("user", vi.fn(() => result.promise) as never);
		store.seed(note());
		const loading = store.load("a", true);
		store.update("a", { title: "Local" });
		result.resolve(note());
		await loading;
		expect(store.get("a")?.draft.title).toBe("Local");
		store.dispose();
	});
	it("keeps saving note A independently after opening note B", async () => {
		vi.useFakeTimers();
		const request = vi.fn().mockResolvedValue({ updatedAt: "saved" });
		const store = new NoteStore("user", request as never);
		store.seed(note("a"));
		store.update("a", { title: "A edit" });
		store.seed(note("b"));
		await vi.advanceTimersByTimeAsync(800);
		expect(request).toHaveBeenCalledWith("/api/v1/notes/a", expect.objectContaining({ body: { title: "A edit" } }));
		expect(store.get("b")?.draft.title).toBe("Title");
		store.dispose();
	});
});

it("opens a provisional note synchronously and queues edits until creation finishes", async () => {
	const creation = deferred<NoteDetail>();
	const request = vi
		.fn()
		.mockImplementationOnce(() => creation.promise)
		.mockResolvedValue({ updatedAt: "saved" });
	const store = new NoteStore("user", request as never);
	const id = store.create(null);
	expect(store.get(id)?.creating).toBe(true);
	store.update(id, { title: "Typed during creation" });
	expect(request).toHaveBeenCalledTimes(1);
	creation.resolve({ ...note(id), title: "", contentMarkdown: "" });
	await store.flush(id);
	expect(request.mock.calls[1]).toEqual([
		`/api/v1/notes/${id}`,
		{ method: "PATCH", body: { title: "Typed during creation" } },
	]);
	expect(store.get(id)?.saveState).toBe("saved");
	store.dispose();
});
it("retries failed creation with the same id and retains its draft", async () => {
	const request = vi
		.fn()
		.mockRejectedValueOnce(new Error("Offline"))
		.mockImplementation(async (_url, options) => ({ ...note(options.body.id), title: "", contentMarkdown: "" }));
	const store = new NoteStore("user", request as never);
	const id = store.create(null);
	await store.flush(id);
	expect(store.get(id)?.saveState).toBe("failed");
	expect(store.get(id)?.creating).toBe(true);
	await store.flush(id);
	expect(request.mock.calls[0][1].body.id).toBe(id);
	expect(request.mock.calls[1][1].body.id).toBe(id);
	expect(store.get(id)?.creating).toBe(false);
	store.dispose();
});

it("merges server pin changes without overwriting a pending body edit", () => {
	const store = new NoteStore("user");
	store.seed(note());
	store.update("a", { contentMarkdown: "Local body" });
	store.patch("a", { isPinned: true });
	expect(store.get("a")?.draft).toMatchObject({ contentMarkdown: "Local body", isPinned: true });
	expect(store.get("a")?.baseline.isPinned).toBe(true);
	store.dispose();
});
it("retains unsaved drafts across store recreation and isolates accounts", async () => {
	const data = new Map<string, string>();
	vi.stubGlobal("sessionStorage", {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => data.set(key, value),
		removeItem: (key: string) => data.delete(key),
	});
	try {
		const first = new NoteStore("user");
		first.seed(note());
		first.update("a", { title: "Recover this" });
		first.dispose();
		const request = vi.fn().mockResolvedValue(note());
		const recovered = new NoteStore("user", request as never);
		await recovered.load("a");
		expect(recovered.get("a")?.draft.title).toBe("Recover this");
		expect(request).not.toHaveBeenCalled();
		const other = new NoteStore("other", request as never);
		await other.load("a");
		expect(other.get("a")?.draft.title).toBe("Title");
		await recovered.flush("a");
		expect(data.has("palace:draft:user:a")).toBe(false);
		recovered.dispose();
		other.dispose();
	} finally {
		vi.unstubAllGlobals();
	}
});
it("discards invalidated list responses from the cache and deduplicates active reads", async () => {
	const response = deferred<{ notes: string[] }>();
	const request = vi
		.fn()
		.mockImplementationOnce(() => response.promise)
		.mockResolvedValue({ notes: ["new"] });
	const store = new NoteStore("user", request as never);
	const a = store.loadList("/api/v1/notes");
	const b = store.loadList("/api/v1/notes");
	expect(request).toHaveBeenCalledTimes(1);
	store.invalidateLists();
	response.resolve({ notes: ["stale"] });
	await Promise.all([a, b]);
	expect(store.getList("/api/v1/notes")).toBeUndefined();
	await store.loadList("/api/v1/notes");
	expect(store.getList("/api/v1/notes")).toEqual({ notes: ["new"] });
	store.dispose();
});

it("does not undo unrelated server metadata acknowledged during an in-flight body save", async () => {
	const response = deferred<Partial<NoteDetail>>();
	const request = vi.fn(() => response.promise);
	const store = new NoteStore("user", request as never);
	store.seed(note());
	store.update("a", { contentMarkdown: "New body" });
	const saving = store.flush("a");
	store.patch("a", { isPinned: true });
	response.resolve({ updatedAt: "saved" });
	await saving;
	expect(request).toHaveBeenCalledTimes(1);
	expect(store.get("a")?.note.isPinned).toBe(true);
	expect(store.get("a")?.baseline.isPinned).toBe(true);
	store.dispose();
});

it("patches cached list previews, ordering, and filter membership without another list request", async () => {
	const request = vi.fn(async (url: string) =>
		url.includes("?") ? { notes: [], nextCursor: null } : { updatedAt: "2026-10-27T12:00:00.000Z" },
	);
	const store = new NoteStore("user", request as never);
	await store.loadList("/api/v1/notes?view=all");
	await store.loadList("/api/v1/notes?view=pinned");
	store.seed(note());
	store.update("a", { contentMarkdown: "New preview" });
	await store.flush("a");
	expect(store.getList<{ notes: Array<{ preview: string }> }>("/api/v1/notes?view=all")?.notes[0].preview).toBe(
		"New preview",
	);
	expect(store.getList<{ notes: unknown[] }>("/api/v1/notes?view=pinned")?.notes).toEqual([]);
	store.update("a", { isPinned: true });
	await store.flush("a");
	expect(store.getList<{ notes: Array<{ id: string }> }>("/api/v1/notes?view=pinned")?.notes[0].id).toBe("a");
	expect(request.mock.calls.filter(([url]) => url.includes("?"))).toHaveLength(2);
	store.dispose();
});

describe("optimistic concurrency", () => {
	const conflict = () => new ApiError("This note was changed elsewhere.", 409, "edit_conflict");
	const versioned = (version: number, extra: Partial<NoteDetail> = {}): NoteDetail => ({
		...note(),
		version,
		...extra,
	});

	it("sends expectedVersion with title/body saves and advances it from each response", async () => {
		const first = deferred<Partial<NoteDetail>>();
		const request = vi
			.fn()
			.mockImplementationOnce(() => first.promise)
			.mockResolvedValue({ updatedAt: "saved", version: 5 });
		const store = new NoteStore("user", request as never);
		store.seed(versioned(3));
		store.update("a", { title: "First" });
		const saving = store.flush("a");
		// Typed while the first save is in flight: must be based on the version that save returns.
		store.update("a", { contentMarkdown: "Second" });
		first.resolve({ updatedAt: "saved", version: 4 });
		await saving;
		expect(request.mock.calls[0][1].body).toEqual({ title: "First", expectedVersion: 3 });
		expect(request.mock.calls[1][1].body).toEqual({ contentMarkdown: "Second", expectedVersion: 4 });
		expect(store.get("a")?.note.version).toBe(5);
		expect(store.get("a")?.saveState).toBe("saved");
		store.dispose();
	});

	it("does not guard metadata-only saves", async () => {
		const request = vi.fn().mockResolvedValue({ updatedAt: "saved" });
		const store = new NoteStore("user", request as never);
		store.seed(versioned(2));
		store.update("a", { isPinned: true });
		await store.flush("a");
		expect(request.mock.calls[0][1].body).toEqual({ isPinned: true });
		expect(store.get("a")?.note.version).toBe(2);
		store.dispose();
	});

	it("uses the version of a just-created note for edits typed during creation", async () => {
		const creation = deferred<NoteDetail>();
		const request = vi
			.fn()
			.mockImplementationOnce(() => creation.promise)
			.mockResolvedValue({ updatedAt: "saved", version: 2 });
		const store = new NoteStore("user", request as never);
		const id = store.create(null);
		store.update(id, { title: "Typed during creation" });
		creation.resolve({ ...note(id), title: "", contentMarkdown: "", version: 1 });
		await store.flush(id);
		expect(request.mock.calls[1][1].body).toEqual({ title: "Typed during creation", expectedVersion: 1 });
		expect(store.get(id)?.note.version).toBe(2);
		store.dispose();
	});

	it("enters a conflict state on edit_conflict, keeps the draft and stops autosaving", async () => {
		vi.useFakeTimers();
		const request = vi.fn().mockRejectedValueOnce(conflict()).mockResolvedValue({ updatedAt: "saved" });
		const store = new NoteStore("user", request as never);
		store.seed(versioned(1));
		store.update("a", { contentMarkdown: "Mine" });
		await vi.advanceTimersByTimeAsync(800);
		expect(store.get("a")?.saveState).toBe("conflict");
		expect(store.get("a")?.error).toBe(EDIT_CONFLICT_MESSAGE);
		store.update("a", { contentMarkdown: "Mine, continued" });
		await vi.advanceTimersByTimeAsync(5000);
		await store.flush("a");
		await store.flushAll();
		expect(request).toHaveBeenCalledTimes(1);
		expect(store.get("a")?.saveState).toBe("conflict");
		expect(store.get("a")?.draft.contentMarkdown).toBe("Mine, continued");
		// Background refreshes must not silently replace the draft either.
		await store.load("a", true);
		expect(request).toHaveBeenCalledTimes(1);
		store.dispose();
	});

	it("reloads the latest version, discarding the draft and leaving the conflict state", async () => {
		const changed = vi.fn();
		const request = vi
			.fn()
			.mockRejectedValueOnce(conflict())
			.mockImplementation(async (url: string) =>
				url.endsWith("/references")
					? { wikilinks: [], backlinks: [] }
					: versioned(7, { contentMarkdown: "Theirs" }),
			);
		const store = new NoteStore("user", request as never, changed);
		store.seed(versioned(6));
		store.update("a", { contentMarkdown: "Mine" });
		await store.flush("a");
		expect(store.get("a")?.saveState).toBe("conflict");
		await store.reload("a");
		expect(store.get("a")).toMatchObject({ saveState: "saved", error: "" });
		expect(store.get("a")?.draft.contentMarkdown).toBe("Theirs");
		expect(store.get("a")?.note.version).toBe(7);
		expect(store.hasPending()).toBe(false);
		expect(changed).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }), expect.anything());
		// Autosave resumes, based on the reloaded version.
		request.mockResolvedValueOnce({ updatedAt: "saved", version: 8 });
		store.update("a", { contentMarkdown: "Theirs and mine" });
		await store.flush("a");
		expect(request).toHaveBeenLastCalledWith("/api/v1/notes/a", {
			method: "PATCH",
			body: { contentMarkdown: "Theirs and mine", expectedVersion: 7 },
		});
		store.dispose();
	});

	it("treats other save errors as retryable failures", async () => {
		const request = vi.fn().mockRejectedValueOnce(new ApiError("Forbidden", 403, "forbidden"));
		const store = new NoteStore("user", request as never);
		store.seed(versioned(1));
		store.update("a", { title: "x" });
		await store.flush("a");
		expect(store.get("a")?.saveState).toBe("failed");
		store.dispose();
	});
});

describe("notes shared with the user", () => {
	const owner = { id: "owner", email: "owner@example.com", name: null };

	it("ignores edits to view-only notes", () => {
		const request = vi.fn();
		const store = new NoteStore("user", request as never);
		store.seed({ ...note(), version: 1, access: { role: "view", owner } });
		store.update("a", { title: "Nope" });
		expect(store.get("a")?.draft.title).toBe("Title");
		expect(store.get("a")?.saveState).toBe("saved");
		expect(request).not.toHaveBeenCalled();
		store.dispose();
	});

	it("saves editable shared notes without adding them to the user's cached lists", async () => {
		const request = vi.fn(async (url: string) =>
			url.includes("?") ? { notes: [], nextCursor: null } : { updatedAt: "saved", version: 2 },
		);
		const store = new NoteStore("user", request as never);
		await store.loadList("/api/v1/notes?view=all");
		store.seed({ ...note(), version: 1, access: { role: "edit", owner } });
		store.update("a", { contentMarkdown: "Shared edit" });
		await store.flush("a");
		expect(request).toHaveBeenLastCalledWith("/api/v1/notes/a", {
			method: "PATCH",
			body: { contentMarkdown: "Shared edit", expectedVersion: 1 },
		});
		expect(store.getList<{ notes: unknown[] }>("/api/v1/notes?view=all")?.notes).toEqual([]);
		store.dispose();
	});
});
