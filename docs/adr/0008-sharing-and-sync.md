# 0008: Shared notes on the web with live collaboration

**Status:** Accepted. Replaces Phase 5 ("web app and real-time
collaboration").

## Context

The owner wants to share notes on the web, with live editing,
flowcharts and whiteboards, and keep the shared copies in sync with the
desktop app. A GPUI app cannot run in a web browser, so the web side is a
separate client and a separate server.

## Decisions

| Topic | Decision |
|---|---|
| Server | Rust (Axum) with PostgreSQL. Self-hosted first (one Docker container and a database). The same code must later support a hosted service. |
| What syncs | The owner marks a folder as shared. All files in that folder sync to the server, so the folder is the same on all of the owner's devices. Other files never leave the machine. |
| Merging | CRDT with `yrs` (compatible with Yjs in the browser). Changes merge automatically, also after offline editing. No change is lost and no conflict dialog shows. On the desktop, files stay plain files on disk; the sync engine converts between file text and the CRDT document. |
| Owners | Only owners have accounts (on a hosted service) or an owner key (on a self-hosted server). Owners make, change and stop links. |
| Guests | Persons who open a link have no account. The browser asks once for a display name, which other editors see at that person's cursor. |
| Links | A link opens one note, or a set of notes that the owner selects. One note can have many links. Each link has its own permission (edit or view), protection and expiry. |
| Bulk actions | The owner can select many notes and make one link for each in one step, with the same settings, and change or stop many links in one step. |
| Protection | Each link can have a PIN (minimum 6 digits) or a password (minimum 8 characters), an expiry date, and can be stopped at any time. There are no unprotected public links. |
| Web access | Edit links permit live editing together with the desktop and other browsers (text and cursors). View links are read-only and update live. |
| History | The server keeps snapshots of each shared note. The owner can see old versions and restore one. |
| Privacy | The server can read the notes: TLS in transit and encryption at rest. Not end-to-end encrypted, so the server can index and show previews. |
| Web client | The current React and CodeMirror packages become the web client only (with `y-codemirror`). The Tauri desktop shell is removed at native parity. Diagrams and whiteboards use the Rust crates from ADR 0007, compiled to WebAssembly. |

## Security requirements

- Link tokens are random (at least 128 bits) and are stored on the server
  only as hashes.
- PINs and passwords are stored as Argon2 hashes. After too many wrong
  tries, the server locks the link for a time. All link and login
  endpoints have rate limits.
- A link gives access only to its notes, never to the rest of the folder.
- A view link can never send changes. The server checks this for each
  message, not only the client.
- Stopping a link or changing its PIN or password closes the open
  sessions of that link at once.
- Sync is never automatic for a folder that the owner did not mark as
  shared. The desktop shows clearly which folders sync and to which server.
- Notes are never sent to an AI provider by the server.

## Consequences

- Saras has three parts: the GPUI desktop app, the sync server, and the
  web client. Only the desktop app is GPUI.
- Real-time sync on plain files needs care when another program changes a
  synced file on disk. The sync engine treats this as a normal edit and
  merges it.
- A hosted service needs more work later: sign-up, quotas, abuse control
  and operations.
