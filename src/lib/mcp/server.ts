import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { insufficientScope } from "@/lib/api/auth";
import { toApiError } from "@/lib/api/errors";
import { hasScope, type Principal } from "@/lib/api/principal";
import { createFolder, listFolders, updateFolder } from "@/lib/services/folders";
import { createNote, getNote, getNoteReferences, listNotes, setNoteArchived, updateNote } from "@/lib/services/notes";
import { searchNotes } from "@/lib/services/search";
import { listTags } from "@/lib/services/tags";
import {
	folderCreateSchema,
	folderListQuerySchema,
	folderUpdateSchema,
	noteCreateSchema,
	noteListQuerySchema,
	noteUpdateSchema,
	PAGE_LIMITS,
	recordIdSchema,
	searchQuerySchema,
	tagListQuerySchema,
	type TokenScope,
} from "@/lib/validation";

/**
 * Palace's MCP tools. Each tool checks the caller's token scope and then calls the same service function
 * as the REST API, after validating its arguments with the same zod schema. Errors are returned as tool
 * results (`isError: true`) carrying the API error code, so the model can see and react to them.
 */

const id = (what: string) => z.string().min(1).max(100).describe(`The ${what} ID.`);
const cursor = z
	.string()
	.min(1)
	.max(100)
	.optional()
	.describe("Pass the `nextCursor` from the previous call to fetch the next page. Omit for the first page.");
const limit = (max: number, fallback: number) =>
	z.number().int().min(1).max(max).optional().describe(`Maximum items to return (1-${max}, default ${fallback}).`);
const tags = z
	.array(z.string().min(1).max(50))
	.max(30)
	.describe("Tag names. Tags are created automatically and matched case-insensitively.");

function result(data: unknown): CallToolResult {
	return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

export function createMcpServer(principal: Principal): McpServer {
	const server = new McpServer(
		{ name: "palace", title: "Palace notes", version: "1.0.0" },
		{
			instructions:
				"Palace is a personal Markdown notes app. Notes have a title, a Markdown body (contentMarkdown), an optional folder and tags, and can link to each other with [[Note title]] wikilinks. Use search_notes to find notes by words, list_notes to browse, and get_note to read a full note before editing it. Archiving is reversible; nothing can be permanently deleted through this server. List results are paginated: when `nextCursor` is not null, call again with `cursor` set to it.",
		},
	);
	const { userId } = principal;

	async function run(scope: TokenScope, work: () => Promise<unknown>): Promise<CallToolResult> {
		try {
			if (!hasScope(principal, scope)) throw insufficientScope(scope);
			return result(await work());
		} catch (error) {
			const apiError = toApiError(error, "MCP tool call");
			return {
				isError: true,
				content: [
					{
						type: "text",
						text: JSON.stringify({
							error: { code: apiError.code, message: apiError.message, details: apiError.details },
						}),
					},
				],
			};
		}
	}

	server.registerTool(
		"search_notes",
		{
			title: "Search notes",
			description:
				"Full-text search over the titles and bodies of the user's active (non-archived) notes. Case-insensitive substring match; returns id, title, a snippet around the match, folder, tags and updatedAt, most recently updated first. Use get_note with a result id to read the full note.",
			inputSchema: {
				query: z.string().min(1).max(200).describe("Words or phrase to look for."),
				limit: limit(PAGE_LIMITS.search.max, PAGE_LIMITS.search.default),
				cursor,
			},
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async (args) =>
			run("read", () =>
				searchNotes(userId, searchQuerySchema.parse({ q: args.query, limit: args.limit, cursor: args.cursor })),
			),
	);

	server.registerTool(
		"list_notes",
		{
			title: "List notes",
			description:
				"List the user's notes, most recently updated first, with title, a short preview, folder, tags, pin and archive state (no full body; use get_note for that). Filter by view, folder or tag. Paginated via nextCursor.",
			inputSchema: {
				view: z
					.enum(["all", "pinned", "archived"])
					.optional()
					.describe(
						'"all" (default) = active notes, "pinned" = pinned active notes, "archived" = archived notes.',
					),
				folderId: id("folder").optional().describe("Only notes directly in this folder (see list_folders)."),
				tag: z.string().min(1).max(50).optional().describe("Only notes with this tag name."),
				limit: limit(PAGE_LIMITS.notes.max, PAGE_LIMITS.notes.default),
				cursor,
			},
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async (args) => run("read", () => listNotes(userId, noteListQuerySchema.parse(args))),
	);

	server.registerTool(
		"get_note",
		{
			title: "Get note",
			description:
				"Read one note in full: title, contentMarkdown, folder, tags, isPinned, archivedAt and timestamps. Set includeReferences to also resolve its outgoing [[wikilinks]] and the notes that link to it (backlinks).",
			inputSchema: {
				id: id("note"),
				includeReferences: z
					.boolean()
					.optional()
					.describe("Also return wikilinks and backlinks (default false)."),
			},
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async (args) =>
			run("read", async () => {
				const noteId = recordIdSchema.parse(args.id);
				const note = await getNote(userId, noteId);
				if (!args.includeReferences) {
					const { wikilinks: _wikilinks, backlinks: _backlinks, referencesLoaded: _loaded, ...rest } = note;
					return rest;
				}
				return { ...note, ...(await getNoteReferences(userId, noteId)), referencesLoaded: true };
			}),
	);

	server.registerTool(
		"create_note",
		{
			title: "Create note",
			description:
				"Create a new note. All fields are optional; contentMarkdown is Markdown and may contain [[Other note title]] wikilinks. Returns the created note including its id.",
			inputSchema: {
				title: z.string().max(200).optional().describe("Note title (max 200 characters)."),
				contentMarkdown: z.string().max(100_000).optional().describe("Markdown body (max 100,000 characters)."),
				folderId: id("folder")
					.optional()
					.describe("Folder to create the note in (see list_folders). Omit for no folder."),
				tags: tags.optional(),
			},
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
		},
		async (args) => run("write", async () => (await createNote(userId, noteCreateSchema.parse(args))).note),
	);

	server.registerTool(
		"update_note",
		{
			title: "Update note",
			description:
				"Change an existing note. Only the fields you pass are changed. contentMarkdown REPLACES the whole body, so read the note with get_note first and send the complete new text. tags REPLACES the full tag list. Set folderId to move the note, or null to remove it from its folder. Returns the updated note.",
			inputSchema: {
				id: id("note"),
				title: z.string().max(200).optional().describe("New title."),
				contentMarkdown: z.string().max(100_000).optional().describe("Complete new Markdown body."),
				folderId: id("folder").nullable().optional().describe("Destination folder ID, or null for no folder."),
				tags: tags.optional().describe("Complete new tag list (replaces existing tags; [] removes all)."),
				isPinned: z.boolean().optional().describe("Pin or unpin the note."),
			},
			annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
		},
		async ({ id: noteId, ...fields }) =>
			run("write", async () => {
				const parsedId = recordIdSchema.parse(noteId);
				await updateNote(userId, parsedId, noteUpdateSchema.parse(fields));
				const {
					wikilinks: _wikilinks,
					backlinks: _backlinks,
					referencesLoaded: _loaded,
					...note
				} = await getNote(userId, parsedId);
				return note;
			}),
	);

	server.registerTool(
		"archive_note",
		{
			title: "Archive note",
			description:
				"Archive a note: it disappears from lists and search but is kept and can be restored with unarchive_note. This is the only way to remove a note through this server.",
			inputSchema: { id: id("note") },
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async (args) => run("write", () => setNoteArchived(userId, recordIdSchema.parse(args.id), true)),
	);

	server.registerTool(
		"unarchive_note",
		{
			title: "Unarchive note",
			description: "Restore an archived note so it appears in lists and search again.",
			inputSchema: { id: id("note") },
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async (args) => run("write", () => setNoteArchived(userId, recordIdSchema.parse(args.id), false)),
	);

	server.registerTool(
		"list_folders",
		{
			title: "List folders",
			description:
				"List the user's folders as a flat list with id, name, parentId (null = top level) and the count of active notes. Rebuild the hierarchy from parentId. Paginated via nextCursor.",
			inputSchema: { limit: limit(PAGE_LIMITS.folders.max, PAGE_LIMITS.folders.default), cursor },
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async (args) => run("read", () => listFolders(userId, folderListQuerySchema.parse(args))),
	);

	server.registerTool(
		"create_folder",
		{
			title: "Create folder",
			description:
				"Create a folder, optionally inside another folder. Sibling folders must have unique names (conflict error otherwise).",
			inputSchema: {
				name: z.string().min(1).max(80).describe("Folder name (1-80 characters)."),
				parentId: id("parent folder")
					.optional()
					.describe("Parent folder ID. Omit to create a top-level folder."),
			},
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
		},
		async (args) => run("write", async () => (await createFolder(userId, folderCreateSchema.parse(args))).folder),
	);

	server.registerTool(
		"update_folder",
		{
			title: "Rename or move folder",
			description:
				"Rename a folder and/or move it under another parent (parentId null = top level). A folder cannot be moved into itself or its own subfolders.",
			inputSchema: {
				id: id("folder"),
				name: z.string().min(1).max(80).optional().describe("New name."),
				parentId: id("parent folder")
					.nullable()
					.optional()
					.describe("New parent folder ID, or null for top level."),
			},
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ id: folderId, ...fields }) =>
			run("write", () => updateFolder(userId, recordIdSchema.parse(folderId), folderUpdateSchema.parse(fields))),
	);

	server.registerTool(
		"list_tags",
		{
			title: "List tags",
			description:
				"List the tags in use on the user's active notes, with the number of notes per tag, alphabetically. Use a tag name with list_notes to see its notes. Paginated via nextCursor.",
			inputSchema: { limit: limit(PAGE_LIMITS.tags.max, PAGE_LIMITS.tags.default), cursor },
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async (args) => run("read", () => listTags(userId, tagListQuerySchema.parse(args))),
	);

	return server;
}
