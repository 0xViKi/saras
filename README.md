# Saras

Saras is a cross-platform developer workstation: a fast code editor that grows
into a full workbench (terminal, language servers, Git, diagrams, AI
assistance and collaboration). It is built with Rust, Tauri 2, React,
TypeScript and CodeMirror 6.

> **Status:** Phase 2 (the editor) is complete. See
> [docs/ROADMAP.md](docs/ROADMAP.md) for what exists today and what comes next.
> Linux is built and tested. Windows has not been tested yet.

## What works today

- Desktop shell (Tauri 2) with an activity bar, a resizable explorer sidebar,
  a tab bar, an editor and a status bar.
- Open a folder (native dialog, recent folders, or drag and drop). The file
  explorer has lazy loading, live refresh from a filesystem watcher, new
  file/folder, inline rename, delete to trash, drag to move, and copy path.
- Open, edit and save text files. Saves are atomic (temp file, fsync,
  rename). Encoding is detected and preserved, including BOMs, UTF‑16 and
  common legacy encodings. The dominant line ending is preserved.
- Detection of external changes: clean buffers reload silently; dirty
  buffers show a conflict banner. Saving never overwrites a newer file on
  disk without asking.
- Tabs: pinning, reordering by drag, "close others / to the right /
  saved", reopen closed tab, and dirty indicators. Horizontal or vertical
  tab lists.
- Editor groups: split right, down, left or up (also by dragging a tab to
  an edge), resizable, with the same file open in several groups sharing
  one buffer and each keeping its own cursor and scroll position. Zen mode.
- Session restore and hot exit: unsaved edits survive quitting and crashes.
  Auto save is optional.
- Command palette, quick open (gitignore-aware fuzzy file search), go to
  line, a language picker (lazy-loaded grammars for over 100 languages),
  and "reopen with encoding" / "save with encoding".
- Editing: autocomplete from the language, document words and snippets;
  bracket closing, auto-indent, indent guides, rulers, minimap, folding,
  multiple cursors, column selection, line moves and copies, comments.
- Navigation: go to symbol, an outline view, breadcrumbs, bookmarks.
- Find in a file with a match count, regex, whole word, case, multi-line
  and find in selection. Search and replace across the workspace with
  include/exclude globs, `.gitignore` support, streaming results and a
  replace preview.
- Keyboard: VS Code, Vim (modal editing, Ex commands) and Emacs-like
  profiles, and a keyboard shortcuts editor with conflict detection and
  import/export.
- Settings per user and per workspace folder.
- Five built-in themes (dark and light), with automatic switching that
  follows the OS colour scheme.
- A searchable settings panel with import, export and reset.

## Quick start

```bash
pnpm install
```

```bash
pnpm dev
```

`pnpm dev` runs `tauri dev` in `apps/desktop`. Platform prerequisites
(WebKitGTK on Linux, WebView2 on Windows) are listed in
[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Repository layout

```
apps/desktop/            Tauri app: React UI (src/) and Rust shell (src-tauri/)
crates/core/             Shared Rust types and errors
crates/file-service/     Access control, encoding, atomic writes, file ops
crates/persistence/      SQLite store: settings, recents, session, recovery
crates/workspace/        Filesystem watcher and file index
crates/search/           Workspace text search and replace
packages/editor/         CodeMirror 6 setup, languages and editor theme
packages/keybindings/    Keybinding parser and resolver (chords, when clauses)
packages/themes/         Theme model, presets, validation and contrast checks
packages/ui/             React UI primitives and design tokens
packages/shared-types/   TypeScript IPC types generated from Rust (ts-rs)
tests/e2e/               WebdriverIO and tauri-driver end-to-end tests
docs/                    Architecture, security, API, ADRs
```

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Development](docs/DEVELOPMENT.md)
- [IPC API](docs/API.md)
- [Security model](docs/SECURITY.md)
- [Performance](docs/PERFORMANCE.md)
- [Roadmap and limitations](docs/ROADMAP.md)
- [Dependencies and licences](docs/DEPENDENCIES.md)
- [Architecture decision records](docs/adr/)
- [Contributing](CONTRIBUTING.md)

## License

Apache-2.0. See [LICENSE](LICENSE).
