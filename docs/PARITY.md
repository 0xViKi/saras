# Parity: Tauri app and native app

The Tauri desktop shell is removed only after the native app (`apps/native`)
does what users need from it (ADR 0006, step N6). This list compares the two
apps feature by feature. "Yes" means the native app has it and it was tested
on Linux. "Part" means some of it. "No" means it is missing.

## Files and workbench

| Feature | Native | Notes |
|---|---|---|
| Open, edit, save with encodings, BOMs, line endings, atomic writes, conflict check | Yes | Same `saras-file-service` code |
| Command-line open of files and folders | Yes | |
| Session restore, hot exit, crash backups | Yes | |
| Auto save (after a delay, or when focus changes) | Yes | `autoSave`, `autoSaveDelay`; skipped when the file changed on disk |
| Explorer: lazy tree, open files | Yes | |
| Explorer: new file or folder, rename, delete to trash, drag to move, copy path | Yes | Context menu, F2, Delete; open tabs follow a move |
| Explorer refresh from a file watcher; reload of changed clean files | Yes | A dirty file keeps the edits and shows "changed on disk" |
| Drag and drop of files or folders onto the window | Part | Files open; a folder opens as the workspace. Not yet tested with a real file manager |
| Tabs: dirty marks, close prompts | Yes | |
| Tabs: pin, drag to reorder, close others / to the right / saved, reopen closed | Yes | Bulk close keeps dirty tabs open |
| Vertical tab list | No | |
| Editor groups (splits) and Zen mode | No | |
| Command palette, quick open, recent files, go to line | Yes | |
| Language picker; reopen or save with another encoding | No | Language comes from the file name |
| Settings file, live apply, light/dark/system theme | Yes | |
| Workspace (per-folder) settings | No | |
| Settings panel with search, import, export, reset | No | Settings are edited as JSON |
| Five built-in themes | Part | Light and dark |

## Editing

| Feature | Native | Notes |
|---|---|---|
| Syntax highlighting (tree-sitter) | Yes | |
| Find and replace in a file (regex, case, whole word) | Yes | gpui-kit search |
| Find in selection, multi-line find | No | |
| Folder search | Yes | |
| Replace across the folder with preview | No | |
| Completion from language servers | Yes | |
| Completion from document words and snippets; snippet manager | No | |
| Multiple cursors, column selection, line move/copy, toggle comment | Part | What the gpui-kit editor gives |
| Folding, indent guides, rulers, minimap | Part | Folding from the editor; no rulers or minimap |
| Go to symbol, outline, breadcrumbs, bookmarks | No | |
| Vim and Emacs keymaps; keyboard shortcuts editor | No | |

## Large files and binary

| Feature | Native | Notes |
|---|---|---|
| Files over 32 MiB open fast | Yes | Read-only viewer |
| Large-file search and line editing | No | |
| Hex viewer with data inspector; encoding inspector | No | Binary files are refused |

## Tools

| Feature | Native | Notes |
|---|---|---|
| Terminal: shells, several terminals, copy and paste | Yes | |
| Terminal: split panes, custom panel height | No | |
| Git: status, stage, unstage, discard, commit, amend, diff, branches, fetch/pull/push, trust check | Yes | |
| Git: history, gutter change markers, explorer and tab decorations | No | |
| Language servers: diagnostics, Problems, completion, hover, go to definition | Yes | |
| Language servers: references, implementations, rename, workspace symbols, formatting, parameter hints | No | |
| Formatting with Prettier; minification | No | Prettier is JavaScript; the native app needs an external formatter or a Rust one |
| Developer tools (encode/decode, hashes, JSON viewer, regex tester, colour picker, UUID, timestamps) | No | |
| File comparison (with saved, with another file, two files) | Part | Git diffs only |

## AI

| Feature | Native | Notes |
|---|---|---|
| Providers, keys in the OS store, consent, streaming, Stop | Yes | |
| Context: selection, file, problems, terminal, with preview | Yes | |
| Context: several files of the workspace | No | |
| Reviewed apply, Undo, Revert | Yes | Whole code block |
| Accept or reject each change separately | No | |

## Diagrams and Markdown

| Feature | Native | Notes |
|---|---|---|
| Markdown preview with Mermaid blocks | Yes | Native |
| Mermaid flowchart and sequence | Yes | Native (`saras-diagram`) |
| Mermaid class, state, ER, Gantt, journey, mind map, pie | No | Shown as source |
| Whiteboard | Yes | Native `.sboard`; Excalidraw is dropped by ADR 0007 |
| Diagram templates | No | |
| Mermaid to whiteboard | Yes | |
| Export SVG | Yes | |
| Export PNG and PDF | No | |
| Linked diagram files drawn in the Markdown preview | No | |

## Platforms

| Item | Native | Notes |
|---|---|---|
| Linux (X11) | Yes | Tested under Xvfb with software rendering |
| Linux (Wayland) | Not tested | |
| Windows | Builds | Compiles and passes Clippy for `x86_64-pc-windows-gnu`; not run. Release builds need `fxc.exe`, so they are made on Windows |
| macOS | Not planned yet | |
