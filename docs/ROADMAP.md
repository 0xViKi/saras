# Roadmap and current limitations

## Product direction

Saras is a notepad on steroids: a fast editor for plain files on disk,
with developer tools added on top. It is not a hierarchical notes app in
the style of CherryTree. Concretely:

- The unit is an ordinary file on disk, in its own encoding and line
  endings. There is no notes database, node tree or proprietary format
  that files must be imported into.
- Opening a file must stay at least as fast as the lightweight editors
  (Notepad, Notepad++, Mousepad, gedit). Every feature is measured
  against that, and features that would slow start-up load only when used.
- Folders are opened as they are on disk; the explorer shows the real
  directory tree.

## Phases

| Phase | Scope | Status |
|---|---|---|
| 0 | Architecture, monorepo, toolchain, docs, ADRs | **Done** |
| 1 | Desktop shell, layout, themes, explorer, open/edit/save, tabs, session restore, hot exit, settings | **Done** (Linux tested) |
| 2 | Editor: CodeMirror setup, languages, editor options, completion and snippets, navigation, find and workspace search/replace, editor groups and vertical tabs, VS Code / Vim / Emacs keymaps, keybinding editor, workspace settings | **Done** (Linux tested) |
| 3 | Performance and developer tools: large-file mode, hex view and encoding inspector, integrated terminal, Git, language servers (LSP) and Problems panel, formatting and minification, developer utilities, Markdown preview, file comparison | **Done** (Linux tested) |
| 4 | AI assistant (OpenAI, Anthropic, Gemini, Ollama, OpenAI-compatible; keys in the OS credential store; context sharing; reviewed, revertible changes), Mermaid previews and export, Excalidraw whiteboards, diagram templates, Mermaid to whiteboard, diagrams in Markdown | **Done** (Linux tested) |
| 5 | Replaced by the sharing phases S1–S4 below (ADR 0008) | Replaced |
| 6 | Hardening: plugin permissions, packaging, auto-update, accessibility and security review | Planned |

## Native rebuild (ADR 0006)

The desktop app is being rebuilt as a native GPUI program in `apps/native`.
The Tauri app stays as it is until the native app reaches parity.

| Step | Scope | Status |
|---|---|---|
| N1 | Core editor: open/edit/save with encodings, line endings and conflict checks; tabs; explorer; status bar; unsaved-changes prompts; large-file viewer; command-line open; `SARAS_PERF` | **Done** (Linux tested) |
| N2 | Session restore and hot exit (with crash backups), settings file applied live, light/dark/system theme, find and replace in a file, folder search, command palette, quick open with recent files, go to line | **Done** (Linux tested) |
| N3 | Terminal panel (PTY plus VT emulation), Git panel (stage, commit, diff, branches, fetch/pull/push, trust check), language servers (diagnostics, Problems list, completion, hover, Go to Definition) | **Done** (Linux tested) |
| N4 | AI assistant: providers from the settings (OpenAI, Anthropic, Gemini, Ollama, OpenAI-compatible), keys in the OS credential store, consent per address, context chips with preview (selection, file, problems, terminal), 15 actions, streaming with Stop, reviewed apply with Undo and Revert | **Done** (Linux tested) |
| N5 | Markdown preview beside the editor (live, with Mermaid blocks drawn), Mermaid flowcharts and sequence diagrams drawn natively (`saras-diagram`) with SVG export, and a whiteboard for `.sboard` files (`saras-board`): shapes, arrows, text, free drawing, colours, undo, Mermaid to board; both crates build for WebAssembly (ADR 0007) | **Done** (Linux tested) |
| N6 | Parity check ([PARITY.md](PARITY.md)), then close the gaps the owner chose, Windows build, packaging, and removal of the Tauri desktop shell (the React packages stay for the web client) | **In progress** |
| N6a | Files and tabs: explorer file operations, file watcher and reload, drag and drop, tab pin/reorder/close others/reopen closed, auto save. Limits: Copy Path and drops from a file manager not tested on this machine (no clipboard tool, no file manager) | **Done** |
| N6b | Editor: split groups, go to symbol and outline, Vim and Emacs keymaps, shortcuts editor, encoding and language pickers | Planned |
| N6c | Tools: hex viewer, developer tools, file comparison, external formatter | Planned |
| N6d | Language server rename, references, symbols and formatting; Git history, gutter markers and decorations | Planned |
| N6e | Windows packaging details, Linux and Windows package scripts, Tauri desktop shell removed | Planned |

## Sharing and sync (ADR 0008)

| Step | Scope | Status |
|---|---|---|
| S1 | Sync server (Axum, PostgreSQL, Docker): owner accounts and owner keys, shared folders, `yrs` CRDT sync, note history with restore | Planned |
| S2 | Links: one note or a selected set, edit or view, PIN or password, expiry, stop, many links per note, bulk make/change/stop | Planned |
| S3 | Web client from the existing React and CodeMirror code: live editing, guest names and cursors, search in a linked set, comments, diagrams and whiteboards through WebAssembly, owner-only AI (off by default) | Planned |
| S4 | GPUI desktop sync client: mark a folder as shared, background sync, live collaboration in the editor, link management | Planned |

### Known limitations of N5

- Mermaid: only flowcharts (`flowchart`, `graph`) and sequence diagrams
  are drawn. Other types show their source and a message. Styles
  (`style`, `classDef`, `linkStyle`), icons, Markdown in labels and
  `click` links are ignored. The layout is close to Mermaid's but not the
  same; very dense graphs can have crossing edges.
- Text in diagrams is measured with a fixed table of character widths, so
  labels in fonts with unusual widths can be a little off centre. CJK and
  emoji are measured as wide characters.
- Markdown preview: CommonMark plus tables, task lists and strikethrough.
  Images are never loaded (their alt text is shown), links are shown but
  not followed, raw HTML is shown as text, and footnotes show only their
  marker. The preview does not scroll with the editor. Italic text needs
  an italic font on the system.
- Export SVG uses the save dialog, which on Linux needs the XDG desktop
  portal (not available in the test container, so the dialog path was not
  tested there; the writer is the same as Save).
- Whiteboard: no rotation, grouping, copy and paste between boards,
  images, connectors that follow shapes, or multi-line text from the text
  field (Enter ends the text; the JSON text view takes `\n`). Labels of a
  Mermaid diagram added to a board are separate text elements. Undo
  history starts again when the tab is reopened or the JSON text is edited.
- Drawing is not cached: each redraw tessellates every visible shape. With
  5,000 shapes all on screen a redraw cost about 120 ms of CPU on the
  software renderer of the test machine (about 30 ms at 100 % zoom).
  Not measured on a GPU.

### Known limitations of N4

- Answers are shown as plain text with code blocks; Markdown is not
  rendered (headings, lists and links show as typed). Code blocks are not
  syntax-highlighted.
- A review applies a whole code block. There is no per-change accept or
  reject, and the proposed text cannot be edited in the review.
- Conversations are kept in memory only; quitting or New Chat ends them.
- No workspace context (attaching several files of the folder), and no
  "insert at cursor" or "new file from block".
- Providers are added by editing `aiProviders` in the settings file; there
  is no provider form or model list yet.
- Tested against a local OpenAI-style test server (streaming, Stop,
  consent, key) only. The system credential store was not available in
  the test container, so keys were tested in the session-only fallback;
  the store itself is covered by `saras-secrets` tests.

### Known limitations of N3

- Terminal: no IME composition, no mouse reporting to programs (mouse
  wheel scrolls, or sends arrow keys in full-screen programs), no URL
  detection, no search in the scrollback, and a fixed panel height of
  280 px. Wide characters can be slightly misaligned if the font has no
  glyph for them. Ctrl+letter keys go to the shell while it has focus; use
  Ctrl+Shift+P for commands.
- Git: no line-level staging, no stash, merge-conflict editor, blame or
  history view. A diff tab is a snapshot; it doesn't update. The status
  refreshes on save, on panel open and after Git commands, not when files
  change on disk.
- Language servers: text is sent in full (not incremental) 300 ms after
  typing pauses, which is slow for very large files. No rename, code
  actions, formatting, signature help, references or symbol search yet.
  Completion snippets are inserted as plain text. Diagnostics of files
  that are not open show in the Problems list but not in an editor until
  the file opens.
- Tested with pyright only (on Linux, X11, software rendering).

### Known limitations of N2

- No split views, Vim/Emacs keymaps, keybinding editor or AI yet (terminal,
  Git and language servers came in N3).
- Folder search can't replace across files; replace works within one file
  (Ctrl+H).
- Settings live in one user file (`settings.json`); there are no
  per-folder settings and no settings UI. The palette's toggles rewrite
  that file with its keys in a fixed layout.
- The explorer can open files and expand folders, but it can't create,
  rename or delete, and it doesn't watch for changes. Quick open re-lists
  the folder each time it opens, capped at 200,000 files.
- The large-file viewer (over 32 MiB) is read-only. The Tauri app can edit
  large files.
- Binary files are refused; there is no hex viewer.
- On Linux, Open, Open Folder and Save As need the XDG desktop portal. Without
  it, the status bar shows the error.
- A changed file on disk is noticed only when you save, not when it
  changes.
- Status messages (including a settings error) show for 4 seconds.
- The built-in prompt dialog doesn't wrap text, so prompt messages are kept
  short.
- Tested on Linux (X11, software rendering) only. Windows and Wayland are
  untested.

## Known limitations of Phase 4

- **Windows is still untested**, including the Windows Credential
  Manager. On Linux the credential store was tested with gnome-keyring
  (Secret Service); KWallet was not tried.
- **Providers:** the end-to-end tests run against a local server that
  speaks the OpenAI-compatible and Ollama formats. OpenAI, Anthropic and
  Gemini request building and response parsing are unit-tested against a
  local mock server from their documented formats, but no request was
  made to the real services.
- **Assistant:** chat only. There is no inline completion (ghost text),
  no tool use or agent mode, and no image input. Token counts shown
  before sending are estimates (characters ÷ 4). Workspace context is a
  size-capped set of files, not a semantic search over the project.
- **Applying changes:** a code block replaces the attached selection, the
  selection it was asked about, or the current document, through a
  review. Unified diffs are not interpreted, and one block changes one
  document. Changes are applied to the buffer; the user saves.
- **Chat history** (up to 30 conversations) is kept in the local database
  in plain text, including the context that was sent.
- **Mermaid:** labels are drawn as SVG text (HTML labels are off so that
  exports match the preview), so Markdown and HTML inside labels are
  limited. PNG and PDF exports are raster images at 2× size; the PDF is
  an image in a PDF, not vector graphics. Exports use the preview's
  light or dark theme.
- **Mermaid to whiteboard:** flowcharts, sequence and class diagrams
  become editable shapes; other diagram types are placed as one image.
- **Whiteboard:** no collaboration, and the shape library panel is hidden
  because it links to a website. Images placed in a drawing are stored
  inside the `.excalidraw` file. Mouse drawing could not be automated
  (WebKitGTK's WebDriver does not produce pointer events), so the tests
  cover editing through paste, saving, reloading, templates and export.
- **Markdown:** only diagrams are embedded. Other images are still shown
  as their alt text, and diagrams linked from outside the open folder
  are not read.
- **Size:** Excalidraw's fonts add about 14 MB to the app (mostly the CJK
  font). Mermaid (about 3 MB) and Excalidraw load only when first used.
- **Performance** of diagrams was measured only roughly, in single runs
  on a debug build (see [PERFORMANCE.md](PERFORMANCE.md)). A 200-node
  Mermaid flowchart takes about 3 s to preview there. The assistant's
  latency was not measured.

## Known limitations of Phase 3

- **Windows is still untested.** The terminal (ConPTY), shell discovery,
  `.cmd` language-server launching and Git path handling are written for
  Windows but have not run there.
- **Terminal:** no shell integration (command marks, working-directory
  tracking), no search in terminal output, no clickable links, and
  terminals are not restored after a restart (by design they are never
  started automatically).
- **Large-file mode** has no syntax highlighting or language features,
  edits whole lines, and searches in about 2 s per GB. The hex viewer is
  read-only.
- **Git:** no hunk or line staging, no stash, blame, rebase or merge
  tools (conflicted files are listed and can be opened and staged once
  fixed). Remote operations that need interactive authentication fail
  with git's message instead of prompting; a credential helper is
  needed.
- **Language servers** are not bundled; Saras shows how to install them.
  Code actions, semantic highlighting, inlay hints and call hierarchy are
  not implemented. The outline and breadcrumbs still come from the
  syntax tree. One server runs per language and folder. Hover works but
  could not be covered by the automated tests.
- **Problems** shows language-server diagnostics only. There is no
  separate Output panel; a server's log opens as a document ("Language
  Server: Show Log").
- **Formatting:** Prettier's built-in languages only (no Prettier
  plugins); project configuration is read from JSON files only, and only
  layout options are used. CSS inside HTML is not minified, and the HTML
  minifier keeps one space between inline elements so rendering cannot
  change. Format Folder skips files with unsaved changes.
- **Developer tools:** the Markdown preview shows images as their alt
  text and links as plain text (nothing is loaded). The regex tester uses
  JavaScript syntax; in WebKit a catastrophic pattern may be abandoned by
  the engine and reported with a warning rather than as a timeout.
  Snippets support tab stops and placeholders but not VS Code variables
  (`$TM_FILENAME` and similar); choice lists insert their first option.
  The JSON viewer parses on the UI thread (up to 64 MB). The colour
  picker has no screen eyedropper.
- **Performance** is measured for large files, hashing and one
  formatting case (see [PERFORMANCE.md](PERFORMANCE.md)); typing latency,
  memory and language-server latency are not.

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
  tree. Languages highlighted with a simple tokenizer (Batch, Fish and
  other legacy modes) have no symbols. Workspace symbols (Ctrl+T) need a
  language server.

## Limitations carried over from Phase 1

These are real gaps, not bugs to discover:

- **No CI yet.** The code avoids Unix-only APIs and handles Windows path
  rules (reserved names, illegal characters, drive paths).
- **macOS** is not a target and has not been built.
- **Files over 32 MiB** open in large-file mode (Phase 3), and binary
  files can be opened in the hex viewer.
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
- **Performance** of startup and workspace search is measured in
  [PERFORMANCE.md](PERFORMANCE.md).
