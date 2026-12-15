# Palace API (v1)

Palace exposes a versioned REST API at `/api/v1` and a remote [MCP](https://modelcontextprotocol.io) server at
`/api/v1/mcp`. The Palace web app uses the same endpoints and service code through its session cookie, so external
clients get exactly what the UI gets. All data is private to the authenticated account: another user's notes,
folders and tags are indistinguishable from missing ones (404).

## Authentication

| Caller              | Credential                           | Notes                                                                                                                                                                                          |
| ------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scripts, agents     | `Authorization: Bearer palace_pat_…` | Personal access token. A request with an `Authorization` header is authenticated by that header only. An invalid, expired or revoked token is rejected (401) and never falls back to a cookie. |
| Palace web app      | next-auth session cookie             | Mutating requests (POST/PATCH/DELETE) must be same-origin (`Sec-Fetch-Site: same-origin` or a matching `Origin`), otherwise 403. This is the CSRF defence.                                     |
| MCP (`/api/v1/mcp`) | Bearer token only                    | Cookies are ignored. Without a valid token: `401` with `WWW-Authenticate: Bearer realm="palace"`.                                                                                              |

The resolver is pluggable (`BearerAuthenticator` in `src/lib/api/principal.ts`), so an OAuth 2.1 access-token verifier can
be added later without changing routes or tools.

### Personal access tokens

Create tokens in the app under **API access** (`/settings/api`). A token is `palace_pat_` followed by 43 base64url
characters (256 random bits). It is shown **once** at creation; Palace stores only its SHA-256 hash. Tokens have a name,
scopes, an optional expiry (30 days, 90 days, 1 year or never) and record when they were last used (to the minute). Revoke a
token on the same page; revocation takes effect on the next request. Each account can hold at most 20 active tokens.

Treat tokens like passwords: keep them out of URLs, logs, shell history and shared machines.

### Scopes

| Scope   | Allows                                                                                                      |
| ------- | ----------------------------------------------------------------------------------------------------------- |
| `read`  | All `GET` endpoints except export; MCP read tools.                                                          |
| `write` | Create and update notes and folders, move, rename, tag, pin, archive and unarchive. Always includes `read`. |

Some operations are **session-only**: they reject every token, whatever its scopes, with `403 forbidden`. These are
permanent note deletion, folder deletion, Markdown export and import, token management and sharing. There is no hard
delete through tokens or MCP; use archive instead.

### Sharing

Notes and folders shared with you by other users are reachable **only from the web app's browser session**
(rules and full contract: [sharing.md](sharing.md)). Tokens and MCP stay strictly scoped to the token owner's own
data: a note shared with the token's owner is a `404` like any other foreign note.

## Errors

Every error has the same JSON body and `Cache-Control: no-store`:

```json
{
	"error": {
		"code": "invalid_request",
		"message": "The request body is invalid.",
		"details": [{ "path": "title", "message": "String must contain at most 200 character(s)" }]
	}
}
```

`details` appears only for validation errors. Branch on `code`, not on `message`.

| Status | `code`                   | Meaning                                                                    |
| ------ | ------------------------ | -------------------------------------------------------------------------- |
| 400    | `invalid_request`        | Invalid JSON, query or body, a foreign folder/parent, or an invalid cursor |
| 401    | `unauthorized`           | Missing, malformed, unknown, expired or revoked credential                 |
| 403    | `forbidden`              | Cross-site cookie request, or a session-only operation called with a token |
| 403    | `insufficient_scope`     | Token lacks the scope (`WWW-Authenticate` names it)                        |
| 404    | `not_found`              | Missing **or another user's** resource                                     |
| 409    | `conflict`               | Duplicate sibling folder name, or the token limit was reached              |
| 409    | `edit_conflict`          | `expectedVersion` is stale: the note changed since; nothing was written    |
| 413    | `payload_too_large`      | Body over 1 MB (2 MB for import)                                           |
| 415    | `unsupported_media_type` | Bodies must be `Content-Type: application/json`                            |
| 409    | `quota_exceeded`         | The account reached its note (5,000) or folder (1,000) limit               |
| 429    | `rate_limited`           | Request budget exhausted; retry after `Retry-After` seconds                |
| 503    | `service_unavailable`    | The rate limiter is temporarily unavailable; retry after `Retry-After`     |
| 500    | `internal_error`         | Unexpected failure. Details are logged on the server, never returned       |

## Conventions

- JSON in and out, UTF-8, ISO-8601 UTC timestamps. Unknown body fields and query parameters are rejected (400).
- `PATCH` changes only the fields you send. `folderId`/`parentId` accept `null`, meaning no folder or the top level.
- **Pagination:** list endpoints accept `limit` and `cursor` and return `nextCursor`. When `nextCursor` is not `null`,
  repeat the request with the same filters and `cursor=<nextCursor>`. Lists reflect live data, not a snapshot.
- `POST /notes` and `POST /folders` accept an optional client-generated UUID `id`. Retrying with the same `id` returns the
  existing resource with `200` instead of creating a duplicate (`201`).

## Endpoints

| Method and path                       | Scope   | Input                                                                                             | Result                                                                                |
| ------------------------------------- | ------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `GET /api/v1/notes`                   | read    | `view=all\|pinned\|archived`, `folderId`, `tag`, `limit` (1–100, default 50), `cursor`            | `{ notes: NoteSummary[], nextCursor }`, most recently updated first                   |
| `POST /api/v1/notes`                  | write   | `id?` (UUID), `title?` (≤200), `contentMarkdown?` (≤100,000), `folderId?`, `tags?` (≤30)          | Note (`201`, or `200` on idempotent replay)                                           |
| `GET /api/v1/notes/{id}`              | read    | –                                                                                                 | Note with `contentMarkdown`, `folder`, `tags`, `version`, `access`                    |
| `PATCH /api/v1/notes/{id}`            | write   | any of `title`, `contentMarkdown`, `folderId`, `tags`, `isPinned`, `archived`; `expectedVersion?` | `{ id, updatedAt, version }` plus `tags`, `wikilinks` or `archivedAt` if they changed |
| `POST /api/v1/notes/{id}/archive`     | write   | –                                                                                                 | `{ id, updatedAt, archivedAt }`                                                       |
| `POST /api/v1/notes/{id}/unarchive`   | write   | –                                                                                                 | `{ id, updatedAt, archivedAt: null }`                                                 |
| `GET /api/v1/notes/{id}/references`   | read    | –                                                                                                 | `{ wikilinks, backlinks, backlinksLimited }`                                          |
| `GET /api/v1/notes/tree`              | read    | `limit` (1–2000, default 500), `cursor`                                                           | `{ notes: [{ id, title, folderId, isPinned, isShared }], nextCursor }`, by title      |
| `DELETE /api/v1/notes/{id}/permanent` | session | –                                                                                                 | `{ deleted: true }`; the note must be archived                                        |
| `GET /api/v1/folders`                 | read    | `limit` (1–1000, default 500), `cursor`                                                           | `{ folders: [{ id, name, parentId, _count: { notes }, isShared }], nextCursor }`      |
| `POST /api/v1/folders`                | write   | `name` (1–80), `parentId?`, `id?` (UUID)                                                          | Folder (`201`/`200`)                                                                  |
| `PATCH /api/v1/folders/{id}`          | write   | `name?`, `parentId?` (rename and/or move; cycles rejected)                                        | `{ id, name, parentId }`                                                              |
| `DELETE /api/v1/folders/{id}`         | session | –                                                                                                 | Deletes the folder and its subfolders; their notes become unfiled                     |
| `GET /api/v1/tags`                    | read    | `limit` (1–1000, default 500), `cursor`                                                           | `{ tags: [{ id, name, normalizedName, noteCount }], nextCursor }`                     |
| `GET /api/v1/search`                  | read    | `q` (≤200), `limit` (1–50, default 30), `cursor`                                                  | `{ results: [{ id, title, preview, folder, tags, updatedAt }], nextCursor }`          |
| `GET /api/v1/export/markdown`         | session | `noteId` **or** `folderId`, or neither for the whole workspace                                    | `.md` file or `.zip` download                                                         |
| `POST /api/v1/import/markdown`        | session | `{ folderId?, files: [{ path, content }] }`                                                       | Import summary                                                                        |
| `GET /api/v1/tokens`                  | session | –                                                                                                 | `{ tokens: TokenMetadata[] }` (never the secret)                                      |
| `POST /api/v1/tokens`                 | session | `{ name, scopes: ["read"] \| ["read","write"], expiresInDays: 1–365 \| null }`                    | Token metadata plus `token` (the secret, shown only this once)                        |
| `DELETE /api/v1/tokens/{id}`          | session | –                                                                                                 | Revoked token metadata                                                                |
| `GET /api/v1/shares`                  | session | `noteId` **or** `folderId` (an item you own)                                                      | `{ shares: [{ id, permission, createdAt, recipient: { id, email, name } }] }`         |
| `POST /api/v1/shares`                 | session | `{ noteId? \| folderId?, email, permission: "view" \| "edit" }`                                   | `{ share }` (`201`, or `200` when it updated an existing share's permission)          |
| `PATCH /api/v1/shares/{id}`           | session | `{ permission: "view" \| "edit" }` (owner only)                                                   | `{ share }`                                                                           |
| `DELETE /api/v1/shares/{id}`          | session | – (the owner revokes, or the recipient removes it)                                                | `{ deleted: true }`                                                                   |
| `GET /api/v1/shared`                  | session | –                                                                                                 | `{ roots, folders, notes }`: everything shared with you, see sharing.md               |
| `POST /api/v1/mcp`                    | read    | MCP JSON-RPC                                                                                      | See below                                                                             |

Tags are created implicitly by setting a note's `tags`. Tag matching is case-insensitive.

Note responses include `version`, which increments on every save of `title` or `contentMarkdown`, and
`access: { role: "owner" | "edit" | "view", owner: { id, email, name } }` (always `owner` for tokens). Send
`expectedVersion` with a `PATCH` to make the save conditional: if the note has changed since, the response is
`409 edit_conflict` and nothing is written. `isShared` on folders and tree notes is `true` when you have shared that
exact item with someone.

### Examples

```sh
export PALACE_URL=https://palace.example.com
export PALACE_TOKEN=palace_pat_...

# Search
curl -s "$PALACE_URL/api/v1/search?q=meeting" -H "Authorization: Bearer $PALACE_TOKEN"

# List pinned notes, then fetch the next page
curl -s "$PALACE_URL/api/v1/notes?view=pinned&limit=20" -H "Authorization: Bearer $PALACE_TOKEN"
curl -s "$PALACE_URL/api/v1/notes?view=pinned&limit=20&cursor=<nextCursor>" -H "Authorization: Bearer $PALACE_TOKEN"

# Create a note in a folder, with tags
curl -s -X POST "$PALACE_URL/api/v1/notes" \
  -H "Authorization: Bearer $PALACE_TOKEN" -H "Content-Type: application/json" \
  -d '{"title":"Standup","contentMarkdown":"- shipped [[API v1]]","folderId":"<folderId>","tags":["work"]}'

# Rename and move a note to the top level
curl -s -X PATCH "$PALACE_URL/api/v1/notes/<noteId>" \
  -H "Authorization: Bearer $PALACE_TOKEN" -H "Content-Type: application/json" \
  -d '{"title":"Standup 2026-12-01","folderId":null}'

# Archive, and restore
curl -s -X POST "$PALACE_URL/api/v1/notes/<noteId>/archive" -H "Authorization: Bearer $PALACE_TOKEN"
curl -s -X POST "$PALACE_URL/api/v1/notes/<noteId>/unarchive" -H "Authorization: Bearer $PALACE_TOKEN"

# Create a subfolder
curl -s -X POST "$PALACE_URL/api/v1/folders" \
  -H "Authorization: Bearer $PALACE_TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Meetings","parentId":"<folderId>"}'
```

## MCP server

`/api/v1/mcp` speaks MCP over Streamable HTTP in stateless mode, with JSON responses and no sessions. Only `POST` is
supported; `GET` and `DELETE` return 405. Authenticate with a personal access token. Connecting requires `read`; write
tools additionally require `write`, and if it is missing they return a tool error with code `insufficient_scope`.

| Tool             | Scope | Purpose                                                                 |
| ---------------- | ----- | ----------------------------------------------------------------------- |
| `search_notes`   | read  | Full-text search over active notes (snippets)                           |
| `list_notes`     | read  | Browse notes by view, folder or tag (paginated)                         |
| `get_note`       | read  | Read a full note, optionally with wikilinks and backlinks               |
| `create_note`    | write | Create a note                                                           |
| `update_note`    | write | Rename, replace the body, move, set tags, pin. Returns the updated note |
| `archive_note`   | write | Archive a note (reversible)                                             |
| `unarchive_note` | write | Restore an archived note                                                |
| `list_folders`   | read  | Flat folder list with `parentId` and note counts                        |
| `create_folder`  | write | Create a folder                                                         |
| `update_folder`  | write | Rename or move a folder                                                 |
| `list_tags`      | read  | Tags in use, with note counts                                           |

### Claude Code

```sh
claude mcp add --transport http palace https://palace.example.com/api/v1/mcp \
  --header "Authorization: Bearer palace_pat_..."
```

Use a read-only token if the agent only needs to look things up.

## Rate limiting

Every REST route and the MCP endpoint share fixed one-minute budgets, enforced in `authorize()`
(`src/lib/api/auth.ts`): 300 requests per account (sessions and tokens together), 120 per token, and 600 per client
IP. Full-workspace or folder ZIP exports have an extra budget of 10 per 10 minutes, and `POST /shares`
(which looks accounts up by email) 30 per 10 minutes. Exhausted budgets return `429`
with `Retry-After`. Budgets live in `RATE_LIMITS` in `src/lib/rate-limit.ts`.

## Development

Database-backed tenant-isolation tests run the real handlers against two users in a **disposable** database:

```sh
TEST_DATABASE_URL=postgresql://user:password@localhost:5432/palace_test_api npm run test:integration
```

The runner refuses databases not named `palace_test` or `palace_test_*`, and any database that matches
`DATABASE_URL`/`DIRECT_URL`. It applies migrations and deletes only the fixture users it created.
