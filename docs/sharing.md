# Sharing notes and folders

Palace users can share a note or a folder with another Palace user. This document is the product rules and the
HTTP contract between the web app and the API.

## Product rules

- **Who can share:** only the owner of a note or folder. Recipients cannot re-share.
- **Finding the recipient:** exact email match (case-insensitive). If no account has that email the API says so
  (`404`, "No Palace user with that email."). There is no autocomplete. Lookups are rate limited per account.
  Sharing with yourself is rejected (`400`).
- **Permissions:** `view` ("Can view") or `edit` ("Can edit"), chosen per share. Sharing again with the same person
  updates the permission instead of creating a duplicate.
- **Folder shares are live and recursive:** a folder share covers every subfolder and every active (non-archived)
  note inside its subtree, including ones added later. A note moved out of the subtree stops being shared through
  that folder. Archived notes are never visible to recipients.
- **Effective permission** for a recipient on a note/folder is the strongest of all shares that cover it (a direct
  note share or a share on any ancestor folder). `edit` beats `view`.
- **What `edit` allows:** changing a note's title and body; creating new notes inside a shared folder (the new
  note is **owned by the folder owner** and counts against the owner's quota). Recipients can never: rename, move,
  create or delete folders; move, pin, tag, archive or delete notes; share.
- **What recipients see:** shared items only appear in the sidebar "Shared" section and in the note editor. They do
  not appear in the recipient's All notes / Pinned / Archived lists, search, tag list, export, or the public
  API/MCP (personal access tokens never get shared access; sharing is browser-session only).
- **Wikilinks inside a shared note** resolve against the **owner's** notes, and are only shown as resolved to a
  recipient when the target note is also accessible to that recipient; otherwise they appear unresolved. Backlinks
  shown to a recipient are limited to source notes the recipient can access.
- **Tags** of a shared note are the owner's tags, shown read-only to recipients.
- **Managing shares:** the owner opens "Share" on the item and sees everyone it is shared with, can change each
  person's permission, and remove them. A recipient can "Remove from shared" on a top-level shared item, which
  deletes their share.
- **Owner indicator:** items the owner has shared directly show a small "shared" icon in the owner's folder tree.
- **No notifications:** the item simply appears in the recipient's "Shared" section.
- **Concurrent edits:** every note has a `version` that increments whenever its title or body is saved. Saves of
  title/body may send `expectedVersion`; if the note has changed since, the save is rejected with `409` and error
  code `edit_conflict`, and nothing is written. The web app always sends it (for owners and editors alike).

## Data model (Prisma)

```prisma
enum SharePermission { VIEW EDIT }

model Share {
  id          String          @id @default(cuid())
  ownerId     String          // owner of the shared note/folder
  recipientId String
  noteId      String?         // exactly one of noteId / folderId (DB CHECK constraint)
  folderId    String?
  permission  SharePermission
  createdAt   DateTime        @default(now())
  updatedAt   DateTime        @updatedAt
  // relations cascade on delete of owner, recipient, note and folder
  @@unique([noteId, recipientId])
  @@unique([folderId, recipientId])
  @@index([recipientId])
  @@index([ownerId])
}

model Note { ... version Int @default(1) }
```

## HTTP contract

All share endpoints are **browser-session only** (`sessionOnly: true`). Errors use the standard
`{ "error": { "code", "message" } }` shape. Permissions are lowercase on the wire: `"view" | "edit"`.

### Managing shares (owner)

`GET /api/v1/shares?noteId=<id>` or `?folderId=<id>` (exactly one) → `200`

```json
{
	"shares": [
		{
			"id": "…",
			"permission": "edit",
			"createdAt": "…",
			"recipient": { "id": "…", "email": "a@b.c", "name": null }
		}
	]
}
```

`404` if the item is not owned by the caller.

`POST /api/v1/shares` body `{ "noteId"?: string, "folderId"?: string, "email": string, "permission": "view" | "edit" }`
→ `201` (created) or `200` (permission updated) with `{ "share": <share as above> }`.
Errors: `404 not_found` (item not owned, or "No Palace user with that email."), `400 bad_request` (yourself,
invalid body), `429` (lookup rate limit).

`PATCH /api/v1/shares/<shareId>` body `{ "permission": "view" | "edit" }` → `200 { "share": … }` (owner only).

`DELETE /api/v1/shares/<shareId>` → `200 { "deleted": true }`. Allowed for the owner (revoke) **and** the recipient
(remove from my Shared).

### Shared with me (recipient)

`GET /api/v1/shared` → `200`

```json
{
  "roots": [
    { "shareId": "…", "kind": "folder", "id": "<folderId>", "permission": "edit",
      "owner": { "id": "…", "email": "owner@x.y", "name": null } },
    { "shareId": "…", "kind": "note", "id": "<noteId>", "permission": "view", "owner": { … } }
  ],
  "folders": [{ "id": "…", "name": "…", "parentId": "…|null", "permission": "edit" }],
  "notes":   [{ "id": "…", "title": "…", "folderId": "…|null", "permission": "view" }]
}
```

- `folders` contains every shared root folder and all of its descendants. A root folder's `parentId` may point at a
  folder the recipient cannot see; the client treats folders listed in `roots` as top-level.
- `notes` contains every active note in those folders plus directly shared notes. A directly shared note's
  `folderId` may point at an invisible folder; the client places notes listed in `roots` at top level.
- Items reachable through several shares appear once, with the effective permission. A root nested inside another
  root (e.g. a folder and one of its subfolders both shared) is still listed in `roots`; the client shows it only once,
  inside its visible ancestor.
- Ordered by name/title. Capped at 2,000 folders and 5,000 notes.

### Notes, as seen by recipients (browser session)

- `GET /api/v1/notes/<id>` and `GET /api/v1/notes/<id>/references` work for recipients with access. Every note
  response (owner or recipient) now includes:

    ```json
    { "version": 3, "access": { "role": "owner" | "edit" | "view", "owner": { "id": "…", "email": "…", "name": null } } }
    ```

- For a recipient of a note shared on its own (not through a folder), `folder` is `null` (the folder's name is not
  disclosed); `folderId` is unchanged.
- `PATCH /api/v1/notes/<id>` by an `edit` recipient may only contain `title`, `contentMarkdown` and
  `expectedVersion`; anything else → `403 forbidden`. A `view` recipient → `403 forbidden`. No access → `404`.
- `PATCH` responses include the new `version`. `expectedVersion` is optional (API/MCP clients may omit it); when
  present and stale the response is `409` with code `edit_conflict`.
- `POST /api/v1/notes` with a `folderId` in a folder shared with the caller with `edit` creates the note owned by
  the folder owner. Tags in that request are rejected (`403`), as is creating in a `view`-only shared folder.
- All other note/folder routes (lists, tree, search, tags, export, archive, delete, folder CRUD) stay strictly
  owner-scoped.

### Owner indicator

- `GET /api/v1/folders` items and `GET /api/v1/notes/tree` items include `"isShared": boolean` — true when the
  caller has shared that exact folder/note with at least one person.
