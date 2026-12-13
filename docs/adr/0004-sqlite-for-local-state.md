# 0004: SQLite for settings, session and hot exit

**Status:** Accepted

## Context

The app keeps settings, recent paths, the session (open tabs, layout) and
copies of unsaved buffers so that nothing is lost on quit or crash. JSON
files are simple but easy to corrupt with partial writes, and awkward for
many small, frequent updates.

## Decision

Use one SQLite database (`rusqlite`, bundled SQLite) in the app data
directory, in WAL mode, with migrations tracked by `PRAGMA user_version`.
Tables: `settings` (JSON per scope), `recent_paths`, `session`,
`recovery`.

## Consequences

- Writes are transactional; a crash cannot leave half a settings file.
- Hot-exit data is plain text in the database, with the same exposure as
  the original files. Secrets must never go here; they will use the OS
  keychain.
- The future web server will use PostgreSQL. A storage trait shared by
  both backends does not exist yet; the SQLite schema is kept simple so
  that it can be introduced.
- Settings are also exportable as JSON from the settings panel.
