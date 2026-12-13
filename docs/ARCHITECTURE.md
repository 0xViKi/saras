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
| `saras-search` | Workspace search and replace: parallel gitignore-aware walk, Rust `regex` (linear time, size-limited), the editor's encoding detection, streaming results, cancellation, and stamp-checked replace that keeps encoding and line endings. |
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
flag, encoding, line ending, language, stamps and banners.

The editor area is a layout tree (`documents/layoutTree.ts`): splits with
sizes, and editor groups as leaves. Each group has its own tabs and one
`EditorView`. Switching tabs swaps the view's state with
`view.setState()`, which keeps undo history, selection and scroll position
without re-rendering React on every keystroke.

A document shown in several groups has one `EditorState` per group, so
each has its own cursor, selection and scroll. An edit in one is replayed
into the others as a change set marked with a `syncEdit` annotation and
`addToHistory: false`, so undo stays per group and nothing echoes back.
`registry.broadcast` sends effects (options, language, bookmarks) to every
instance. A document closes when its last tab closes; closing one of
several tabs never prompts.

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
evaluates `when` clauses (`&&`, `||`, `!`). Letter and digit keys are
matched by physical key code (`KeyA`, `Digit1`), and punctuation too when
a modifier is held, so a shortcut stays at the same position on any
keyboard layout. `mod` is Ctrl on Windows and Linux.

Editing commands (line moves, comments, multi-cursor, folding, find, the
Emacs commands) are named commands in `packages/editor/src/commands.ts`,
bound in the application keymap with `when: editorFocus` (the editor
text). CodeMirror's own keymap keeps only typing, cursor keys, undo/redo
and Tab, so every shortcut is listed, searchable and rebindable in one
place, and chords never split between two resolvers.

The resolver is built from the active profile's defaults
(`profileBindings`: VS Code; Vim, which hands Vim's Ctrl keys to the
editor; Emacs, which adds Emacs keys over the VS Code set) followed by
user bindings, which can add keys or remove defaults (`-command`). The
editor part of a profile (the Vim plugin, the Emacs mark) is installed in
every buffer through a compartment.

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

There are two scopes. User settings are stored as `global`; overrides
for a folder are stored as `workspace:<folder path>` and loaded when the
folder opens. The effective value is the override if there is one. A few
settings (keyboard profile, hot exit) apply to the whole application and
cannot be overridden. User keybindings are stored separately, as
`keybindings`.

### Search

Find in a file is a CodeMirror panel (`packages/editor/src/find.ts`) with
its own state field and match highlighter, so find in selection can limit
both the count and the highlights. Workspace search runs in
`saras-search`: the UI sends the query plus the text of open documents
(so results match unsaved edits), and receives batches of file matches
over a Tauri channel. Replacing changes open documents in their editors
and writes other files on disk through the native side, which checks
each file's stamp first.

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

- **Terminal (Phase 3):** a `saras-terminal` crate (portable-pty) with
  streaming over Tauri channels, as workspace search does, and an
  xterm.js panel in a new bottom panel area of the layout.
- **LSP, Git, formatting (Phase 3):** new crates behind the same command
  and access-registry pattern. LSP traffic over channels, not `invoke`.
  Symbols from a language server can replace the syntax-tree symbols
  behind the same outline and breadcrumbs.
- **Large files (Phase 3):** a separate viewer that pages through the
  file natively instead of loading it into an `EditorState`.
- **Diagrams and AI (Phase 4):** secrets go to the OS keychain, never
  SQLite.
- **Web app and collaboration (Phase 5):** an Axum server reusing the
  `core`, `file-service`, `search` and `persistence` crates, with
  PostgreSQL in place of SQLite behind a storage trait. The edit replay
  between editor groups is the local precursor of collaborative sync.
- **Plugins (Phase 6):** run with a declared permission manifest.
