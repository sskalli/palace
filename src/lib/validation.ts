import { PASSWORD_MIN_LENGTH } from "@/lib/password-policy";
import { z } from "zod";
import { parseWikilinkTargets } from "@/lib/wikilinks";

/** Caps derived NoteLink rows and link-resolution work per save. */
export const MAX_WIKILINKS_PER_NOTE = 500;

const markdownSchema = z
	.string()
	.max(100_000)
	.refine(
		(value) => parseWikilinkTargets(value).length <= MAX_WIKILINKS_PER_NOTE,
		`A note can contain at most ${MAX_WIKILINKS_PER_NOTE} unique wikilinks.`,
	);

const passwordSchema = z
	.string()
	.min(PASSWORD_MIN_LENGTH)
	.max(72)
	.refine((value) => Buffer.byteLength(value, "utf8") <= 72);

export const noteCreateSchema = z
	.object({
		id: z.string().uuid().optional(),
		title: z.string().max(200).optional().default(""),
		contentMarkdown: markdownSchema.optional().default(""),
		folderId: z.string().trim().min(1).max(100).nullable().optional(),
		tags: z.array(z.string().trim().min(1).max(50)).max(30).optional().default([]),
	})
	.strict();

export const noteUpdateSchema = z
	.object({
		title: z.string().max(200).optional(),
		contentMarkdown: markdownSchema.optional(),
		folderId: z.string().trim().min(1).max(100).nullable().optional(),
		tags: z.array(z.string().trim().min(1).max(50)).max(30).optional(),
		isPinned: z.boolean().optional(),
		archived: z.boolean().optional(),
		/** Optimistic concurrency: reject the save with `edit_conflict` unless the note is still at this version. */
		expectedVersion: z.number().int().min(1).max(2_147_483_647).optional(),
	})
	.strict()
	.refine(
		({ expectedVersion: _expectedVersion, ...fields }) =>
			Object.values(fields).some((field) => field !== undefined),
		"At least one field is required",
	);

export const folderCreateSchema = z
	.object({
		id: z.string().uuid().optional(),
		name: z.string().trim().min(1).max(80),
		parentId: z.string().trim().min(1).max(100).nullable().optional(),
	})
	.strict();

export const folderUpdateSchema = z
	.object({
		name: z.string().trim().min(1).max(80).optional(),
		parentId: z.string().trim().min(1).max(100).nullable().optional(),
	})
	.strict()
	.refine((value) => Object.values(value).some((field) => field !== undefined), "At least one field is required");

export const registrationSchema = z
	.object({
		email: z
			.string()
			.trim()
			.email()
			.max(254)
			.transform((value) => value.toLowerCase()),
		name: z.string().trim().max(80).optional().default(""),
		password: passwordSchema,
		/** Honeypot: hidden from people, so any value means an automated submission. */
		website: z.string().max(200).optional().default(""),
		/** HMAC-signed render timestamp (see form-token.ts). */
		formToken: z.string().max(128).optional().default(""),
		turnstileToken: z.string().max(2048).optional(),
	})
	.strict();

export const recordIdSchema = z.string().trim().min(1).max(100);

/** A bounded page size for list endpoints; query strings arrive as text, so it is coerced. */
export function limitSchema(defaultLimit: number, maxLimit: number) {
	return z.coerce.number().int().min(1).max(maxLimit).default(defaultLimit);
}
/** Opaque continuation token returned as `nextCursor` by the previous page. */
export const cursorSchema = recordIdSchema.optional();

export const PAGE_LIMITS = {
	notes: { default: 50, max: 100 },
	tree: { default: 500, max: 2000 },
	folders: { default: 500, max: 1000 },
	tags: { default: 500, max: 1000 },
	search: { default: 30, max: 50 },
} as const;

export const noteListQuerySchema = z
	.object({
		view: z.enum(["all", "pinned", "archived"]).default("all"),
		folderId: recordIdSchema.optional(),
		tag: z.string().trim().min(1).max(50).optional(),
		cursor: cursorSchema,
		limit: limitSchema(PAGE_LIMITS.notes.default, PAGE_LIMITS.notes.max),
	})
	.strict();
export type NoteListQuery = z.infer<typeof noteListQuerySchema>;

export const noteTreeQuerySchema = z
	.object({ cursor: cursorSchema, limit: limitSchema(PAGE_LIMITS.tree.default, PAGE_LIMITS.tree.max) })
	.strict();
export const folderListQuerySchema = z
	.object({ cursor: cursorSchema, limit: limitSchema(PAGE_LIMITS.folders.default, PAGE_LIMITS.folders.max) })
	.strict();
export const tagListQuerySchema = z
	.object({ cursor: cursorSchema, limit: limitSchema(PAGE_LIMITS.tags.default, PAGE_LIMITS.tags.max) })
	.strict();

export const searchQuerySchema = z
	.object({
		q: z.string().trim().max(200).default(""),
		cursor: cursorSchema,
		limit: limitSchema(PAGE_LIMITS.search.default, PAGE_LIMITS.search.max),
	})
	.strict();
export type SearchQuery = z.infer<typeof searchQuerySchema>;

export const exportQuerySchema = z
	.object({ noteId: recordIdSchema.optional(), folderId: recordIdSchema.optional() })
	.strict()
	.refine((value) => !(value.noteId && value.folderId), "Choose a single note or folder to export.");

export const TOKEN_SCOPES = ["read", "write"] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];

export const tokenCreateSchema = z
	.object({
		name: z.string().trim().min(1).max(80),
		scopes: z
			.array(z.enum(TOKEN_SCOPES))
			.min(1)
			.max(TOKEN_SCOPES.length)
			// Writing without reading is not useful for any client (updates return data), so write implies read.
			.transform((scopes): TokenScope[] => (scopes.includes("write") ? ["read", "write"] : ["read"])),
		/** Days until expiry, or null for a token that does not expire. */
		expiresInDays: z.number().int().min(1).max(365).nullable().default(90),
	})
	.strict();
export type TokenCreateInput = z.infer<typeof tokenCreateSchema>;

export const SHARE_PERMISSIONS = ["view", "edit"] as const;
export type SharePermissionName = (typeof SHARE_PERMISSIONS)[number];

const exactlyOneTarget = (value: { noteId?: string; folderId?: string }) =>
	(value.noteId === undefined) !== (value.folderId === undefined);
const SHARE_TARGET_MESSAGE = "Choose exactly one of noteId or folderId.";

export const shareListQuerySchema = z
	.object({ noteId: recordIdSchema.optional(), folderId: recordIdSchema.optional() })
	.strict()
	.refine(exactlyOneTarget, SHARE_TARGET_MESSAGE);

export const shareCreateSchema = z
	.object({
		noteId: recordIdSchema.optional(),
		folderId: recordIdSchema.optional(),
		email: z.string().trim().email().max(254),
		permission: z.enum(SHARE_PERMISSIONS),
	})
	.strict()
	.refine(exactlyOneTarget, SHARE_TARGET_MESSAGE);
export type ShareCreateInput = z.infer<typeof shareCreateSchema>;

export const shareUpdateSchema = z.object({ permission: z.enum(SHARE_PERMISSIONS) }).strict();
