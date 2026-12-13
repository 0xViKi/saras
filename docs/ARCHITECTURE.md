# Architecture

This document describes the system as it is in Phase 1, and where the
later phases plug in.

## Overview

```
┌──────────────────────── Tauri window (WebView) ────────────────────────┐
│ React 19 UI (apps/desktop/src)                                         │
│   components/   Workbench, Explorer, TabBar, EditorHost, Overlays...   │
│   state/        zustand stores: ui, layout, workspace, session...      │
│   documents/    document lifecycle, dirty tracking, save, recovery     │
│   commands/     command registry + keybinding dispatcher               │
│   ipc/          typed wrappers over invoke() and events                │
│                                                                        │
│ packages/editor (CodeMirror 6)   packages/keybindings   packages/ui    │
└───────────────▲───────────────────────────────┬────────────────────────┘
                │ events                        │ invoke (JSON, typed by ts-rs)
┌───────────────┴───────────────────────────────▼────────────────────────┐
│ Rust shell (apps/desktop/src-tauri)                                    │
│   commands/   files, workspace, store, bootstrap                       │
│   state.rs    AppState { AccessRegistry, Store, watchers }             │
├────────────────────────────────────────────────────────────────────────┤
│ crates/file-service   crates/persistence   crates/workspace   core     │
└────────────────────────────────────────────────────────────────────────┘
```

The Rust side owns everything that touches the operating system: files,
the database, watchers and dialogs. The webview never gets general
filesystem access. It calls a small, fixed set of commands, and every path
argument is checked against the access registry (see
[SECURITY.md](SECURITY.md)).

## Rust crates

| Crate | Responsibility |
|---|---|
| `saras-core` | `CoreError` / `ErrorKind`, `TextEncoding`, `LineEnding`, `DirEntry`, `FileStamp`. No I/O. |
| `saras-file-service` | `AccessRegistry` (which paths the UI may touch), encoding detection, `read_text` / `write_text`, `write_atomic`, directory operations, name validation. |
| `saras-persistence` | SQLite `Store` (WAL, migrations via `PRAGMA user_version`): settings by scope, recent paths, session blob, hot-exit recovery entries. |
| `saras-workspace` | `WorkspaceWatcher` (notify, debounced batches, noise filtering) and `list_files` (gitignore-aware walk for quick open). |
| `saras-desktop` | Tauri app: command handlers, app state, drag and drop, logging. |

Each crate is testable without Tauri. Command handlers are thin: they
resolve paths through `AppState`, then run blocking work on the Tokio
blocking pool.

### Text I/O pipeline

Read: bytes → binary check → encoding detection (BOM → BOM-less UTF‑16
heuristic → strict UTF‑8 → `chardetng` guess) → decode (a lossy decode is
flagged and the document opens read-only) → line-ending analysis →
normalisation to `\n`. The result carries everything needed to write the
file back byte-for-byte: `encoding`, `hasBom`, `lineEnding`, and a
`FileStamp` (mtime in ms plus size).

Write: the editor text is converted back to the chosen line ending and
encoded. A character that the target encoding can't represent is an
`unencodable` error, never a silent replacement. If `expected` is given
and the file on disk no longer matches it, the result is a `conflict`
error unless `overwrite` is set. The bytes are written by `write_atomic`:
a temporary file in the same directory, fsync, rename over the target,
then (on Unix) fsync of the directory. Symlinks are resolved so the target
is replaced, not the link. Permissions are carried over. If the directory
is not writable but the file is, the write falls back to an in-place write
and logs it.

## Frontend

### Documents and buffers

CodeMirror `EditorState` objects live in a plain-JS `DocRegistry`, outside
React. React state (`useDocs`) holds only metadata: path, title, dirty
flag, encoding, line ending, language, stamps and banners. One `EditorView`
is mounted. Switching tabs swaps its state with `view.setState()`, which
keeps undo history, selection and scroll position per document without
re-rendering React on every keystroke.

Editor options (tab size, word wrap, line numbers and others) are applied
through CodeMirror compartments, so a settings change reconfigures every
open buffer in place.

Dirty tracking compares the current document with the last saved
`Text`. Changes are debounced into a recovery entry in SQLite (hot exit)
and, if enabled, into auto save.

### Commands and keybindings

All user actions are commands in a registry (`commands/appCommands.ts`)
with an id, a title, an optional `when` predicate and a handler. The
command palette, menus and keybindings all go through the registry.
`@saras/keybindings` parses bindings (`mod+k mod+s`), resolves chords, and
evaluates `when` clauses. Letter and digit keys are matched by physical
key code (`KeyA`, `Digit1`), so a shortcut stays at the same position on
any keyboard layout. `mod` is Ctrl on Windows and Linux.

### Themes

A theme is a validated JSON object of colour tokens (`ui`, `editor`,
`syntax`). `applyTheme` writes the tokens as CSS custom properties on
`:root`. The UI and the CodeMirror theme read only these variables, so
switching themes is one style recalculation. Contrast of text tokens is
checked in unit tests against WCAG AA.

### Settings

`settings/schema.ts` declares every setting: key, type, default,
description, enum options, and an availability flag for options that are
not implemented yet (shown disabled with "Not available yet"). The store
keeps only values that differ from the defaults. The values are validated
on load and on import.

### Session and recovery

On every relevant change the session (open folder, tabs, active tab,
layout sizes, per-document cursor and scroll position) is saved to SQLite,
debounced. At startup, `bootstrap` returns settings, session, recovery
entries and recents in one call. Documents with a recovery entry are
restored with their unsaved content and marked dirty. A document whose
file changed on disk meanwhile gets a conflict banner instead of a silent
merge.

## Generated IPC types

Rust structs crossing the IPC boundary derive `ts_rs::TS`. Running
`pnpm gen:types` (which runs `cargo test export_bindings`) regenerates
`packages/shared-types/src/generated`. The frontend imports only from
`@saras/shared-types`, so a contract change shows up as a type error.

## Where later phases attach

- **Terminal (Phase 2):** a `saras-terminal` crate (portable-pty) with
  streaming over Tauri channels, and an xterm.js panel in a new bottom
  panel area of the layout.
- **Split groups and vertical tabs (Phase 2):** document state is already
  separate from the view, so several `EditorView`s can show the same
  `EditorState` family.
- **LSP and Git (Phase 3):** new crates behind the same command and
  access-registry pattern. LSP traffic over channels, not `invoke`.
- **AI, diagrams, plugins (Phases 4–5):** secrets go to the OS keychain,
  never SQLite. Plugins run with a declared permission manifest.
- **Web app and collaboration (Phase 6):** an Axum server reusing the
  `core`, `file-service` and `persistence` crates, with PostgreSQL in
  place of SQLite behind a storage trait.
