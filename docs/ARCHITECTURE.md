# Architecture

This document describes the system as it is at the end of Phase 4, and
where the later phases plug in.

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
│   commands/   files, workspace, store, search, large, terminal, git,   │
│               lsp, tools                                               │
│   state.rs    AppState { AccessRegistry, Store, watchers, terminals,   │
│               large files, git repos, language servers, operations }   │
├────────────────────────────────────────────────────────────────────────┤
│ core  file-service  persistence  workspace  search  large-file         │
│ terminal  git  lsp  tools                                              │
└───────────────────┬────────────────────────────────────────────────────┘
                    │ child processes (only on user action)
          shells (PTY) · git CLI · language servers (stdio)
```

The Rust side owns everything that touches the operating system: files,
the database, watchers, dialogs and child processes. The webview never gets general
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
| `saras-large-file` | Files too big for the editor: sparse background line index (memchr), on-demand line reads, line-level piece-table edits, streaming atomic save with re-index, cancellable search over a snapshot. |
| `saras-terminal` | Shell discovery per platform and PTY sessions (portable-pty, ConPTY on Windows) with incremental UTF-8 decoding of output. |
| `saras-git` | Drives the `git` CLI in machine-readable formats: status (porcelain v2), file contents at revisions, stage/unstage/discard, commit, history, branches, remote operations with cancellation, and detection of repository config that would run programs. |
| `saras-lsp` | Language-server processes: stdio transport with `Content-Length` framing and size limits, stderr log tail, graceful stop, program resolution (PATH, `.cmd`/`.bat` on Windows). The protocol itself is handled in the frontend. |
| `saras-tools` | Streaming hashing (MD5, SHA-1, SHA-2) with progress and cancellation; PNG to one-page PDF for diagram export. |
| `saras-secrets` | API keys in the OS credential store (`keyring`), bound to an endpoint origin, with an in-memory session store as fallback. |
| `saras-ai` | Chat with OpenAI, Anthropic, Gemini, Ollama and OpenAI-compatible servers: request building and response parsing per provider (`protocol.rs`), streaming over SSE or NDJSON, cancellation, timeouts, size limits and key redaction (`client.rs`). |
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
settings (keyboard profile, hot exit, and every setting that names a
program to run) apply to the whole application and cannot be
overridden. User keybindings are stored separately, as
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

### Bottom panel and terminal

The bottom panel hosts Problems and Terminal views. Terminals are
xterm.js instances kept outside React; each pane owns a native PTY session
whose output arrives over a Tauri channel. While a terminal has focus,
only terminal and panel shortcuts are resolved, so keys such as Ctrl+W
and Ctrl+K reach the shell.

### Viewers and tool tabs

A document has a `viewer`: the text editor (default), `large`, `hex`,
`diff` or `tool`. Non-editor viewers are React components in the same
tab and group system. The diff viewer (`@codemirror/merge`) compares any
two sides: a Git revision, the index, the working tree, the saved file on
disk or an open buffer. Tool tabs (encode/decode, hashing, JSON, regex,
colour, UUID, timestamps, snippets, Markdown and diagram previews) keep their inputs
per tab in `tools/toolState.ts`, so switching tabs does not lose them, and
read from or write back to the last text editor (`tools/source.ts`).

### AI assistant

`ai/` holds the frontend side: provider configuration (`config.ts`,
persisted in its own settings scope, without keys), context collection
(`context.ts`: selection, documents, files, workspace with limits,
terminal output, problems), prompt assembly (`prompt.ts`), the chat
store with streaming and history (`chat.ts`), and applying code blocks
(`apply.ts`). A code block is applied through an editable review
(`createReviewView` in `@saras/editor`, built on `@codemirror/merge`),
then dispatched to the buffer as one undoable change. The edit is
recorded so the chat can revert it. The sidebar (`components/ai/`) sits
to the right of the editor area.

### Diagrams

- **Mermaid** (`diagrams/mermaid.ts`) is loaded on first use and renders
  one diagram at a time. A Mermaid document gets a preview tool tab
  (`components/diagrams/MermaidPreview.tsx`) that re-renders as the text
  changes and keeps the last good diagram under any error.
- **Whiteboards:** an `.excalidraw` document is a normal text document
  (JSON) shown by `ExcalidrawView` instead of the editor. Canvas edits
  are serialized back into the buffer, so saving, dirty state, hot exit
  and the text view all keep working. Text changes made elsewhere are
  loaded into the canvas. Excalidraw is loaded lazily (`excalidrawLib.ts`);
  its fonts are served from the app (`vite.config.ts`).
- **Templates** (`mermaidTemplates.ts`, `whiteboardTemplates.ts`) create
  untitled documents. Whiteboard templates are element skeletons; arrow
  geometry is computed from the shapes they connect.
- **Conversion** uses `@excalidraw/mermaid-to-excalidraw`.
- **Export** (`exporting.ts`) produces SVG text, PNG through a canvas and
  PDF natively from that PNG.
- **Markdown** previews draw Mermaid blocks and linked diagram files
  (`embed.ts`).

### Git

`state/git.ts` opens the repository containing the workspace folder,
asks for trust when needed, and refreshes status after filesystem events
(debounced 250 ms). Explorer, tab and status-bar decorations and the
Source Control view are derived from that one status. Gutter change
markers compare the buffer with the index blob, which is fetched only
when its id changes.

### Language servers

`lsp/manager.ts` builds on `@codemirror/lsp-client`. One server process
runs per server definition and workspace folder; every open document of
that language is synchronised to it (incrementally), whether or not it is
shown. The native side only frames messages; requests from the server
(configuration, workspace edits, message requests, progress) are
answered in the frontend. Diagnostics are kept per document and feed the
Problems panel and status bar. Servers start on user action, or when a
matching file opens if `lsp.autoStart` is on.

### Formatting and other workers

Formatting and minification run in a module Web Worker
(`format/worker.ts`) that imports Prettier and the minifiers lazily.
Results come back as text; the main thread turns them into minimal edits
(`@codemirror/merge` diff) and applies them as one undo step only if the
document is unchanged since the request. Format on save hooks into the
save pipeline before encoding. The regex tester uses its own worker,
terminated on timeout.

## Generated IPC types

Rust structs crossing the IPC boundary derive `ts_rs::TS`. Running
`pnpm gen:types` (which runs `cargo test export_bindings`) regenerates
`packages/shared-types/src/generated`. The frontend imports only from
`@saras/shared-types`, so a contract change shows up as a type error.

## Where later phases attach

- **Web app and collaboration (Phase 5):** an Axum server reusing the
  `core`, `file-service`, `search` and `persistence` crates, with
  PostgreSQL in place of SQLite behind a storage trait. The edit replay
  between editor groups is the local precursor of collaborative sync.
- **Plugins (Phase 6):** run with a declared permission manifest.
  Language-server definitions and snippets are already plain data that a
  plugin could contribute.
