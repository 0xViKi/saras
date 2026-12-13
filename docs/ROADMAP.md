# Roadmap and current limitations

## Phases

| Phase | Scope | Status |
|---|---|---|
| 0 | Architecture, monorepo, toolchain, docs, ADRs | **Done** |
| 1 | Desktop shell, layout, themes, explorer, open/edit/save, tabs, session restore, hot exit, settings | **Done** (Linux tested) |
| 2 | Editor: CodeMirror setup, languages, editor options, completion and snippets, navigation, find and workspace search/replace, editor groups and vertical tabs, VS Code / Vim / Emacs keymaps, keybinding editor, workspace settings | **Done** (Linux tested) |
| 3 | Performance and developer tools: large-file mode and hex view, integrated terminal, language servers (LSP), Git, formatting, problems and output panels | Planned |
| 4 | Diagrams (Excalidraw, Mermaid) and the AI assistant (pluggable providers, keys in the OS keychain) | Planned |
| 5 | Web app (Axum + PostgreSQL) and real-time collaboration | Planned |
| 6 | Hardening: plugin permissions, packaging, auto-update, accessibility and security review | Planned |

## Known limitations of Phase 2

- **Windows is still untested**, as in Phase 1. Key handling is written
  for Windows and Linux (`mod` is Ctrl), but no Windows build has run.
- **Vim** is provided by `@replit/codemirror-vim`. Normal, insert,
  visual (character, line, block) and replace modes, operators, motions,
  text objects, registers, macros, marks, `/` search, `.` repeat and the
  `:` command line work. Saras adds `:w :q :wq :x :wa :qa :e :sp :vs :new
  :bn :bp :bd :only`. There is no `.vimrc`, no `Ctrl+W` window commands
  (use `:sp`/`:vs` and the group shortcuts), and the unnamed register is
  not the system clipboard. Vim mode resets to Normal when switching tabs.
- **Emacs** is an Emacs-like key profile, not Emacs: mark and region,
  kill ring (appending kills, yank-pop), movement, case and `C-x` chords
  for files and windows. No Lisp, minibuffer, keyboard macros, rectangles
  or incremental search (C-s opens the find panel and steps through
  matches).
- **Regex dialects differ.** Find in a file uses JavaScript regular
  expressions (the editor's engine). Workspace search uses Rust `regex`
  syntax, which runs in linear time but has no look-around or
  backreferences. Both are named in the UI.
- **Find in a file** runs JavaScript regex on the UI thread. Counting
  stops after 9,999 matches or 40 ms, but a single pathological pattern
  on a very long line can still stall the editor briefly.
- **Workspace replace** writes files that are not open straight to disk
  (each only if unchanged since the search, keeping encoding and line
  endings). That cannot be undone with Undo. Open files are changed in the
  editor and left unsaved. Files with mixed line endings or undecodable
  bytes are skipped, not rewritten. Individual matches cannot be excluded,
  only whole files.
- **Workspace search** decodes files with the same encoding detection as
  the editor and skips binary files and files over the size limit
  (32 MB by default).
- **Workspace settings** are stored in Saras's database, keyed by folder
  path, not in a file in the folder, so they are not shared through
  version control. Renaming or moving the folder loses them.
- **Symbols** (outline, go to symbol, breadcrumbs) come from the syntax
  tree, not from a language server. Languages highlighted with a simple
  tokenizer (Batch, Fish and other legacy modes) have no symbols.
- **Formatting, the terminal and other Phase 3 features** are listed in
  the palette and say they are not available yet.

## Limitations carried over from Phase 1

These are real gaps, not bugs to discover:

- **No CI yet.** The code avoids Unix-only APIs and handles Windows path
  rules (reserved names, illegal characters, drive paths).
- **macOS** is not a target and has not been built.
- **Files over 32 MiB** are refused with a clear message. There is no
  large-file mode yet, and no hex viewer: binary files show a "binary
  file" notice instead of opening.
- **Themes:** five built-in themes. Custom theme import is not exposed in
  the UI yet, though the validator for it exists in `@saras/themes`.
- **Conflict detection** compares modification time (ms) and size. An
  external edit that keeps both the same is not detected. Content hashing
  is a possible later addition.
- **Mixed line endings** are flagged in the status bar and, on save,
  normalised to the file's dominant line ending.
- **Symlinks** that point outside the workspace are refused from the
  explorer (see [SECURITY.md](SECURITY.md)). Open them with Open File (Ctrl+O).
- **Recent paths** remain accessible to the UI until removed from the
  recent list. This is what lets the session restore without asking.
- **Performance** is measured for startup and workspace search only (see
  [PERFORMANCE.md](PERFORMANCE.md)).
- **No bottom panel** (terminal, problems, output) yet.
