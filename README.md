# Saras

Saras is a cross-platform developer workstation: a fast code editor that grows
into a full workbench (terminal, language servers, Git, diagrams, AI
assistance and collaboration). It is built with Rust, Tauri 2, React,
TypeScript and CodeMirror 6.

> **Status:** Phase 4 (AI assistant and diagrams) is complete. See
> [docs/ROADMAP.md](docs/ROADMAP.md) for what exists today and what comes next.
> Linux is built and tested. Windows has not been tested yet.

## What works today

- Desktop shell (Tauri 2) with an activity bar, a resizable explorer sidebar,
  a tab bar, an editor and a status bar.
- Open files and folders from the command line (`saras notes.md src/`).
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
- Large files: anything over the editor limit (32 MiB by default) opens in
  large-file mode, which reads lines from disk as you scroll, with go to
  line, search and line editing. A hex viewer with a data inspector, and
  an encoding inspector.
- Integrated terminal in a bottom panel: your shells (Bash, Zsh, Fish,
  PowerShell, cmd, Git Bash, WSL...), tabs and split panes, a custom shell
  path, copy and paste.
- Git through your installed `git`: Source Control view (stage, unstage,
  discard, commit, amend), branches, fetch/pull/push, history, a side by
  side or inline diff viewer, gutter change markers, and explorer and tab
  decorations. Repositories whose config would run programs must be
  trusted first.
- Language servers (TypeScript/JavaScript, Python, Rust, Go, C/C++, C#,
  Java and more, or your own definition): diagnostics and a Problems panel,
  completion, hover, parameter hints, go to definition/references/
  implementations, rename across files, workspace symbols and
  server formatting. Servers start only when you ask, unless auto start
  is on.
- Formatting with Prettier (format document, selection, on save, whole
  folder, with an optional preview) and minification of JavaScript, CSS,
  HTML and JSON.
- Developer tools in tabs: encode/decode (Base64, URL, hex, HTML, JSON,
  ROT13), hashing of text or files (MD5 and SHA-1 marked insecure; file
  hashing is streamed natively) with hash comparison, JSON viewer,
  regex tester with a hard time limit, colour picker with contrast,
  UUID generator, timestamp converter and a snippet manager. A sanitised
  Markdown preview, and file comparison (with the saved file, with another
  file, or two files).
- An optional AI assistant in a right sidebar for OpenAI, Anthropic,
  Gemini, Ollama and OpenAI-compatible servers (local models included).
  - Keys are kept in the OS credential store and bound to their endpoint.
  - Responses stream.
  - You choose what is sent: the selection, files, the workspace (with
    limits), terminal output or problems. Each item can be previewed, and
    you confirm before anything first goes to a remote provider.
  - Suggested code changes are reviewed as diffs, can be accepted or
    rejected per change, and can be reverted.
- Diagrams:
  - Mermaid files with a live preview and syntax errors by line.
  - Excalidraw whiteboards (`.excalidraw`) saved as normal files.
  - Templates: flowchart, fishbone, mind map, sequence, architecture,
    network, UML class, ERD, data flow and threat model, plus Mermaid
    flowchart, sequence, class, state, ER, Gantt, journey and mind map.
  - Conversion from Mermaid to a whiteboard.
  - Export to SVG, PNG and PDF.
  - Mermaid blocks and linked diagram files drawn inside the Markdown
    preview.

## Native app (in progress)

`apps/native` is the native rebuild on GPUI ([ADR 0006](docs/adr/0006-native-gpui-app.md)),
which opens files in about 0.1 s. It already has an editor with syntax
highlighting, tabs, an explorer, encoding-preserving saves with conflict
checks, a large-file viewer, session restore with hot exit, live settings,
themes, find and replace, folder search, quick open, a command palette, a
terminal, a Git panel, language servers, an optional AI assistant, a
Markdown preview with Mermaid diagrams, and a whiteboard.
See the [roadmap](docs/ROADMAP.md) for what's missing.

| Key | Action |
|---|---|
| Ctrl+P | Go to file (type `:` and a number to go to a line) |
| Ctrl+Shift+P or F1 | Command palette |
| Ctrl+F / Ctrl+H | Find / replace in the file |
| Ctrl+Shift+F | Search the folder |
| Ctrl+G | Go to line |
| Ctrl+, | Open settings |
| Alt+Z | Toggle word wrap |
| Ctrl+B | Show or hide the sidebar |
| Ctrl+O, Ctrl+K Ctrl+O, Ctrl+N | Open file, open folder, new file |
| Ctrl+S, Ctrl+Shift+S, Ctrl+W | Save, save as, close tab |
| Ctrl+Tab, Ctrl+Shift+Tab | Next and previous tab |
| Ctrl+\` / Ctrl+Shift+\` | Show or hide the terminal / new terminal |
| Ctrl+Shift+C / Ctrl+Shift+V | Copy / paste in the terminal |
| Ctrl+Shift+G | Git panel (Ctrl+Enter in the message commits) |
| Ctrl+Shift+M | Problems list |
| F12, Ctrl+Space, Ctrl+K Ctrl+I | Go to definition, suggestions, hover (with a language server) |
| Ctrl+Shift+A | AI assistant (Ctrl+Enter in the message sends) |
| Ctrl+Shift+V or Ctrl+K V | Markdown or Mermaid preview beside the editor |
| Ctrl+Shift+B | Board: switch between the board and its JSON text |
| Ctrl+Shift+T | Reopen the last closed tab |
| Ctrl+K Shift+Enter | Pin or unpin the tab |
| F2 / Delete (in the explorer) | Rename / move to the trash |

Start a language server with "Language Server: Start" in the command
palette (or set `"lspAutoStart": true`). Saras does not install servers;
it uses the ones on PATH (rust-analyzer, pyright, typescript-language-server,
gopls, clangd and others), and `lspServers` in the settings adds or changes
them.

The AI assistant is optional and sends nothing until you add a provider to
`aiProviders` in the settings and press Send, for example:

```json
"aiProviders": {
  "ollama": { "kind": "ollama", "model": "llama3.2" },
  "openai": { "kind": "openAi", "model": "<model id>" }
},
"aiProvider": "ollama"
```

Kinds are `openAi`, `anthropic`, `gemini`, `ollama` and `openAiCompatible`
(with `endpoint`). Keys are set with "AI: Set API Key…" and kept in the
system credential store, never in the settings. "AI: Explain Code",
"AI: Refactor" and the other AI commands attach your selection (or the
file, problems or terminal output) and fill in the request; you can see
exactly what is attached before you send it. A code block in an answer
changes your file only after you review it and press Apply. Set
`"aiEnabled": false` to remove the assistant.

Right-click a file or folder in the explorer for New File, New Folder,
Rename, Move to Trash and Copy Path. Drag an entry onto a folder to move
it; open tabs follow. Right-click a tab to pin it or to close other tabs.
Drop files on the window to open them. Saras watches the open folder: a
file that changes on disk reloads if it has no unsaved changes, and shows
"changed on disk" if it has. Set `"autoSave": "afterDelay"` (with
`autoSaveDelay` in milliseconds) or `"onFocusChange"` to save files
without Ctrl+S.

### Diagrams and whiteboards

Open a Markdown file and press Ctrl+Shift+V: the preview follows your
typing, and ` ```mermaid ` blocks are drawn as diagrams (flowcharts and
sequence diagrams; other types show their source). `.mmd` files get a
diagram view with zoom. "Export SVG…" saves a diagram as SVG. Nothing in a
preview is run or fetched: links are not followed and images are not
loaded.

"File: New Board" makes a whiteboard; boards are saved as `.sboard` (JSON)
files. Tools: V select, R rectangle, O ellipse, D diamond, A arrow,
L line, T text, P draw. Double-click a shape to type its label. Delete
removes, Ctrl+Z / Ctrl+Shift+Z undo and redo, Ctrl+D duplicates, `[` and
`]` change the order, the mouse wheel pans, Ctrl+wheel zooms and Shift+1
fits the board in the view. "Board: Insert Mermaid from Clipboard" turns a
copied Mermaid diagram into shapes you can edit. `.excalidraw` files open
as JSON text.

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
apps/native/             Native desktop app on GPUI (being built; see ADR 0006)
crates/core/             Shared Rust types and errors
crates/file-service/     Access control, encoding, atomic writes, file ops
crates/persistence/      SQLite store: settings, recents, session, recovery
crates/workspace/        Filesystem watcher and file index
crates/search/           Workspace text search and replace
crates/large-file/       Line index, paging, edits and saves for huge files
crates/terminal/         Shell discovery and PTY sessions
crates/git/              Git through the git CLI
crates/lsp/              Language-server processes and message framing
crates/tools/            Streaming file hashing, PNG to PDF
crates/secrets/          API keys in the OS credential store
crates/ai/               AI provider clients (streaming, cancellation)
crates/diagram/          Mermaid subset: parse, lay out, SVG (also WebAssembly)
crates/board/            Whiteboard model and .sboard format (also WebAssembly)
packages/editor/         CodeMirror 6 setup, languages and editor theme
packages/keybindings/    Keybinding parser and resolver (chords, when clauses)
packages/themes/         Theme model, presets, validation and contrast checks
packages/ui/             React UI primitives and design tokens
packages/shared-types/   TypeScript IPC types generated from Rust (ts-rs)
tests/e2e/               WebdriverIO and tauri-driver end-to-end tests
scripts/bench/           Open-time and memory benchmarks against other editors
prototypes/gpui-viewer/  Experiment: native GPUI viewer for large files (not built with the app)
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
