# Changelog

## 0.7.0 - 2026-12-02

### Added

- Public REST API at `/api/v1` for notes, folders, tags and search (list, read, create, update, archive). The web app uses the same API. See [docs/api.md](docs/api.md).
- Personal access tokens, managed from **API access** in the sidebar: read or write scope, optional expiry, revocable. Tokens can never permanently delete anything.
- MCP server at `/api/v1/mcp` (token only) so AI agents such as Claude Code can search and edit notes.
- Bot protection for sign-in and sign-up: rate limits per IP and email, a progressive lockout per email and IP, a honeypot, a minimum form-fill time, and optional Cloudflare Turnstile.
- API rate limits (per account, token and IP), a limit on invalid tokens, and per-account note and folder caps.

### Changed

- The editor is wide by default; the width choice is remembered per device and shared by all notes.
- New collapse-all-folders icon, and an icon for **API access** in the sidebar.
- Registration requires passwords of at least 10 characters, rejects passwords found in known data breaches, and refuses cross-site requests.
- Sign-in and sign-up responses no longer reveal whether an email is registered.
- The unversioned `/api/*` resource routes were replaced by `/api/v1` (`/api/auth` is unchanged).

### Fixed

- Ctrl/Cmd+click on a link in a heading or table opened it twice.
- Wikilinks can be Ctrl/Cmd+clicked in the editor, including links typed since the last save.

### Security

- Nonce-based Content-Security-Policy, clickjacking protection, HSTS, Referrer-Policy and Permissions-Policy headers.
- Next.js upgraded to 16.4.6.

### Upgrade notes

- Run `npm run db:deploy` to add the `ApiToken` and `RateLimitBucket` tables.
- Optional environment variables: `TURNSTILE_SECRET_KEY` and `NEXT_PUBLIC_TURNSTILE_SITE_KEY` (Turnstile), `PASSWORD_BREACH_CHECK=off` (skip the breach check), `TRUST_PROXY_HEADERS=true` (self-hosting behind a proxy).

## [0.6.0](https://github.com/sskalli/palace/pull/46) - 2026-11-03

### Added

- Drag and drop folders and Markdown files to import them into the open folder or workspace root.

### Changed

- The note's copy button is displayed only on hover and when the cursor is there.

### Fixed

- Added a scrollbar to the folders section in the left sidebar.

## [0.5.0](https://github.com/sskalli/palace/pull/41) - 2026-10-29

### Added

- Link folders in the note editor path to their corresponding folders.
- Wrap selections with characters such as `(`, `{`, `[`, `~`, and `*` instead of replacing them.
- Download individual notes or folders, preserving the folder hierarchy.
- Add a copy shortcut to single- and triple-backtick blocks without moving the cursor when clicked.
- Add a button next to the new-folder button to collapse all folders.
- Include folders in search.

### Removed

- Hide the wide editor on mobile.

## [0.4.0](https://github.com/sskalli/palace/pull/33) - 2026-10-27

### Changed

- Improved performance for note creation, opening, saving, and editing.

## [0.3.3](https://github.com/sskalli/palace/pull/30) - 2026-10-22

### Changed

- Improved Markdown rendering in write mode.
- Updated Next.js to 16.4.2 for a hotfix.

## [0.3.2](https://github.com/sskalli/palace/pull/26) - 2026-10-19

### Removed

- Removed the `n` shortcut for creating a new note.

## [0.3.1](https://github.com/sskalli/palace/pull/24) - 2026-10-19

### Removed

- Disabled live rendering for lists.

## [0.3.0](https://github.com/sskalli/palace/pull/22) - 2026-10-19

### Added

- Added live Markdown rendering in the note editor using CodeMirror.

## [0.2.0](https://github.com/sskalli/palace/pull/19) - 2026-10-19

### Added

- Use the note or folder title as the browser tab title when viewing it.
- Added a wide editor.

### Fixed

- Fixed the sidebar not collapsing on mobile when creating a note.

## 0.1.0

- Initial MVP integration and app bootstrap, with basic note creation, pinning, and archiving.
