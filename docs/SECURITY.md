# Security model

## Threat model

The editor opens files that the user does not control: cloned
repositories, downloads, logs. The main risk is content that escapes the
webview, such as a crafted file or a future bug in a dependency. Saras
reduces this by limiting what the webview can do, even if it were fully
compromised:

1. It can only call the commands listed in [API.md](API.md).
2. Those commands only touch paths the user explicitly chose.
3. It cannot load remote code or reach the network. The only network
   traffic is the optional AI assistant's, made natively, to an endpoint
   the user configured, when the user presses Send (see
   [AI providers](#ai-providers)).

Since Phase 3 Saras also runs programs: shells in the terminal, `git`
and language servers. Each of those runs with the user's own rights, so
the rule is that **nothing runs without an explicit user action**, and
nothing a repository contains can choose the program (see below).

## Path access grants

`AccessRegistry` (`crates/file-service/src/access.rs`) holds the set of
granted **roots** (workspace folders) and granted **files**. A path from
the webview is canonicalised (symlinks resolved; `..` removed) and must be
a granted file or lie inside a granted root. Otherwise the command fails
with `accessNotGranted`.

Grants are created only by user actions handled on the Rust side:

- native Open File, Open Folder and Save As dialogs;
- files or folders dropped onto the window by the OS;
- files or folders named on the command line when Saras starts
  (`saras notes.md src/`). They are granted by the same `grant_file` and
  `grant_folder` calls the dialogs use, and added to the recent list in
  the same way. Paths that do not exist are refused and reported; options
  (`-x`) are ignored. Opening a path never runs anything in it;
- the recent list: the UI can ask to reopen a recent folder, and a path
  from a restored session is re-granted if it matches a recent file or
  lies inside a recent folder. The recent list itself is only written by
  the grant functions, never directly by the webview. `remove_recent`
  lets the user withdraw a path.

Destructive or creating operations (`create_file`, `create_dir`,
`rename_path`, `delete_path`) additionally require the path to be inside a
granted **root**, so a single file opened through a dialog never lets the
UI create or delete its siblings.

Because paths are canonicalised before the check, a symlink inside a
workspace that points outside it resolves to its target and is refused.
This is deliberate. The cost is that such files cannot be opened from the
explorer; open them with Open File (Ctrl+O) instead.

**Known property:** anything in the recent lists stays reachable by the UI
across restarts until it is removed from the list. This is what makes
session restore work without asking again.

## Tauri configuration

- Commands are declared in the app manifest (`build.rs`), and the main
  window's capability (`capabilities/main.json`) lists exactly those
  commands plus six core permissions (event listen/unlisten, window
  set-title/close/destroy, webview zoom) and read/write of clipboard
  text (`clipboard-manager`, used by the terminal's copy and paste).
  There is no `fs`, `shell`, `http` or `opener` plugin: programs are
  started only by the fixed Rust commands described below.
- `withGlobalTauri` is off, and `freezePrototype` is on. A few
  dependencies assign `toString`/`valueOf` on objects that inherit them
  from the frozen `Object.prototype` (xterm.js, dayjs inside Mermaid);
  a build step (`vite.config.ts`) rewrites those assignments into
  `Object.defineProperty`, so the hardening stays on.
- A navigation guard (`src-tauri/src/navigation.rs`) refuses any
  navigation of the window away from the app (a link in a document or a
  drawing cannot load a web page into it). Links in whiteboards are
  copied to the clipboard instead of opened.
- Content Security Policy: `default-src 'self'`, `script-src 'self'`
  (no `eval`, no inline scripts), `connect-src` limited to the app's own
  files (Excalidraw reads its bundled fonts) and the IPC endpoint, and `object-src`, `frame-src`, `base-uri` and `form-action`
  set to `'none'`. `style-src` allows `'unsafe-inline'` because CodeMirror
  injects style elements at runtime.
- Fonts are bundled (`@fontsource-variable`, and Excalidraw's fonts under
  `/excalidraw-assets/`); nothing is fetched at runtime.
- Web workers (formatting, regex tester) are bundled same-origin scripts,
  allowed by `script-src 'self'`.

## File safety

- Saves are atomic, so a crash leaves either the old file or the new one,
  never a truncated mix.
- A save checks the on-disk stamp first and never overwrites a file that
  changed since it was read without explicit confirmation.
- Text that the target encoding cannot represent is refused instead of
  being written as `?` or an HTML entity.
- A file decoded with replacement characters opens read-only, so saving
  cannot silently corrupt it.
- By default, delete asks for confirmation and moves to the OS trash. A
  workspace root itself can never be renamed or deleted from the UI.
- File content is never executed or evaluated.

## Search and replace

- `search_workspace` only searches inside a granted folder. The text of
  open documents sent with a search is used only for paths that resolve
  inside a grant; other paths are ignored.
- `replace_in_files` checks the grant for every file, and rewrites a file
  only if its stamp still matches the one the search saw. A file changed
  since then is reported, not overwritten. Files with mixed line endings
  or bytes that could not be decoded are skipped, so a replace cannot
  normalise or corrupt them. The UI asks for confirmation first, and
  open documents are changed in their editors, where undo works.
- Search patterns use the Rust `regex` crate, which runs in linear time
  (no catastrophic backtracking). Patterns are limited to 10,000 bytes
  and 16 MB once compiled. Find in a file uses JavaScript regular
  expressions on the current document only, with match counting stopped
  after 40 ms.
- Replacement text is inserted literally, except for capture-group
  references in regex mode. Nothing is evaluated.

## Settings and keybindings

- Workspace settings are stored in Saras's database, keyed by folder,
  not in a file inside the repository. Opening a folder therefore cannot
  change settings, and a cloned repository cannot rebind keys.
- Workspace settings cannot change application-wide settings (keyboard
  profile, hot exit).
- Imported settings and keybindings are validated against the schema and
  the key grammar; anything invalid is dropped and reported. A keybinding
  can only name a command; it cannot carry code.
- The Vim `:e` command opens files only through the same access checks
  as the explorer; Ex commands that run shell commands (`:!`) are not
  implemented.

## Running programs

### Integrated terminal

A terminal is code execution by design: it starts the user's shell with
the user's rights. Saras never starts one on its own (a restored session
does not respawn shells), and never types into one except when the user
runs "Run Selected Text in Terminal". Shells come from the system list
(`/etc/shells` and `$SHELL` on Linux; PowerShell, cmd, Git Bash and WSL on
Windows) or from `terminal.customShellPath`, which must be an absolute
path to an existing file. The working directory must be a granted path.
Every shell is killed when the window closes.

### Git

Saras runs the user's `git` command-line tool. Git can be made to run
programs by repository-local configuration (`core.fsmonitor`,
`core.hooksPath`, filters, `diff.*.textconv`, `include.path` and similar).
A cloned repository cannot ship its `.git/config`, but an unpacked archive
or a shared folder can. So before any git command runs, Saras reads the
repository's local config, and if it contains such keys it refuses every
command until the user trusts that repository. The decision is stored in
a native-only settings scope that the webview cannot read or write.
Hooks in `.git/hooks` run on commit, as they would on the command line;
clones never contain them. Remote operations (fetch, pull, push) only run
when the user asks and can be cancelled; credentials stay with git's own
credential helper.

### Language servers

A language server is a program that reads, and often executes, project
code (build scripts, compiler plugins, `tsconfig` plugins). Servers start
only when the user starts one, unless the user turned on `lsp.autoStart`.
The program is looked up on `PATH` or given as an absolute path; the
folder it runs in must be granted. At most 16 servers run at once,
messages over 64 MB are refused, and all servers are killed on exit.
Hover and completion documentation from a server is Markdown rendered
through the same sanitizer as the Markdown preview. Edits a server asks
for (rename, code actions) are applied to open editors and left unsaved.

### Settings that choose programs

`git.path`, `terminal.customShellPath`, `terminal.customShellArgs`,
`lsp.servers` and `lsp.autoStart` are application-only settings. A
folder's workspace settings cannot set them, so opening a repository can
never choose a program to run or make one start by itself.

## AI providers

The assistant is optional (`ai.enabled`, on by default but inert until a
provider is set up) and turning it off removes it from the UI.

- **Nothing is sent without Send.** A request contains the conversation,
  the user's instructions and the context chips the user attached.
  Each chip opens a preview of exactly the text that is sent. The
  composer names the destination ("Sends to api.openai.com", or "this
  computer" for local servers) and estimates the size. Attaching the
  workspace lists the files first and asks; it is capped by
  `ai.workspaceMaxFiles` and `ai.workspaceMaxKB`, skips binary and large
  files, and is never attached automatically.
- **Consent per origin.** The first request to a provider on another
  computer asks for confirmation, naming the origin and the amount of data.
  Changing the endpoint to another origin asks again.
- **Keys** are stored in the OS credential store (`saras-secrets`, using
  `keyring`: Windows Credential Manager, the Secret Service on Linux,
  the Keychain on macOS) under the service `dev.saras.Saras`. The key
  never returns to the webview: the UI can set, delete and ask whether
  one exists. Each key is bound to the endpoint origin it was saved for and is
  never sent anywhere else, so editing an endpoint cannot leak a key to a
  new host. Where no credential store is available, a key can be kept in
  memory for the session only. Keys are not in SQLite, settings,
  localStorage or logs.
- **Requests** are made by `saras-ai` with `reqwest` + rustls. Redirects
  are not followed, connect and read timeouts apply, and request and
  response sizes are capped. Error messages from providers are redacted
  of the key before they reach the UI or the log. Logs record only the
  provider id, kind, model and message count.
- **Changes are proposals.** A code block from a response is applied only
  through a review that shows each change as a diff, can be edited, and
  applies to the editor buffer (undoable, revertible from the chat). It
  is never written to disk by itself, and it is refused if the document
  changed since the review opened. Responses are rendered as Markdown
  through the same sanitizer as the preview, and code is never run.
- AI settings are application-only: a folder's workspace settings cannot
  configure a provider or change the limits.

## Untrusted content in tools

- **Markdown preview** renders with `marked`, then through Saras's HTML
  sanitizer: raw HTML is escaped, images are shown as their alt text,
  links are inert text, and only a short allow-list of elements and
  attributes survives. Nothing in a preview can load a resource or run
  script (the CSP would also block both).
- **Diagrams.** Mermaid runs with `securityLevel: "strict"` (labels are
  sanitized, click handlers and scripts are disabled) and loads nothing.
  The Markdown preview draws ```` ```mermaid ```` blocks, and image links
  to `.mmd`, `.mermaid` and `.excalidraw` files, which are read only from
  inside the open folder (or the Markdown file's folder when none is
  open). Excalidraw's AI, collaboration and library-browsing features are
  not enabled; exports are written only to the path chosen in the save
  dialog (`export_dialog` grants just that file).
- **Formatting and minification** (Prettier, Terser, csso,
  html-minifier-terser) run in a Web Worker on the document text. They
  parse code but never evaluate it. Project Prettier configuration is
  read only from JSON (`.prettierrc`, `.prettierrc.json`, the `prettier`
  key of `package.json`), and only layout options are used; JavaScript
  config files and plugins are never loaded.
- **Regex tester** patterns run in a dedicated worker that is terminated
  after 2 seconds, so a catastrophic pattern cannot freeze the UI.
  WebKit's engine may also give up on heavy backtracking by itself and
  report no match; the tester warns when a single match attempt is slow.
- **Hashing:** MD5 and SHA-1 are offered for checksums only and are
  labelled as unsafe for security. Files are hashed natively in 1 MB
  chunks, so any size works in constant memory, and can be cancelled.
- **Large files and hex view** read through the same access checks, in
  bounded chunks. Large-file saves stream to a temporary file and replace
  the original atomically, after checking the file did not change.

## Data at rest

`saras.db` (SQLite) stores settings, recent paths, the session and
hot-exit copies of unsaved buffers, user snippets and the list of
trusted Git repositories. The hot-exit copies are plain text, with the
same exposure as the files themselves, in the user's app data directory.
AI provider settings (endpoints, models, options, which origins
the user agreed to send data to) and chat history are stored there too;
chat history contains what was sent, including attached context, and can
be deleted from the History view. API keys are never stored there: they
are in the OS credential store (see [AI providers](#ai-providers)).

## Native app (`apps/native`)

The native GPUI app (ADR 0006) has no webview and no IPC, so there is no
untrusted UI layer to guard against. It reads and writes files through the
same `saras-file-service` code as the Tauri app, and touches only paths the
user picked in a dialog, clicked in the explorer or passed on the command
line. It also opens files that the user picks in quick open or in folder
search results, and restores the tabs of the last session.

- Saves are atomic and check the on-disk stamp. A file that changed since
  it was read is overwritten only after the user chooses Overwrite. This
  also holds for text restored by hot exit: its saved stamp is the one from
  before the restart, so a file changed in between is caught as a conflict.
- Closing a tab with unsaved changes always asks: Save, Don't Save or
  Cancel. Closing the window asks too, unless hot exit is on (the
  default), in which case the unsaved text is kept for the next start
  instead. If keeping it fails, the window asks as usual.
- **Unsaved text is stored locally.** With hot exit on, the text of a
  modified document is copied to `state.db` 1.5 seconds after edits pause,
  so a crash doesn't lose it, like an editor's swap file. It is not
  encrypted, and it never leaves the machine. Saving the file, undoing back
  to the saved text, or choosing Don't Save deletes the copy. Turning off
  `hotExit` in the settings stops these copies. A running copy of Saras
  deletes only the backups it wrote or restored, so two running copies
  can't delete each other's.
- Settings are a JSON file the user edits. Unknown keys and out-of-range
  values are refused with an error, and the previous settings stay in
  place. The palette's toggles rewrite only that file, atomically, and not
  while it has unsaved changes in a tab.
- Folder search and quick open read only the open folder, honour
  `.gitignore`, skip hidden files unless `includeHiddenFiles` is set, and
  skip files over 32 MiB. Regular expressions are compiled with a size
  limit, so a pathological pattern is refused rather than hanging.
- A file decoded with replacement characters, or one the user can't write,
  opens read-only, and saving it back to the same path is refused.
- Files over 32 MiB open in a read-only viewer.
- File operations in the explorer (new, rename, move, delete) act only on
  the entry the user right-clicked, selected or dragged, and use the
  file-service checks: names that are not valid on Windows or Linux are
  refused, a rename or move never replaces an existing entry, and a folder
  can't be moved into itself. Delete moves the entry to the system trash,
  only after a prompt; Saras never deletes files permanently. Tabs with
  unsaved changes stay open when their file is moved to the trash.
- The folder watcher only reads. A change on disk reloads a tab only when
  the tab has no unsaved changes; otherwise the edits stay and the tab
  shows "changed on disk". Closing many tabs at once (Close Others, Close
  Saved) skips tabs with unsaved changes.
- Auto save is off by default. When it is on, it saves only files that
  already have a path, and if the file changed on disk it skips the save
  and says so, so an auto save never overwrites someone else's change.
- Opening a file never runs anything.
- **AI assistant.** The same rules as the Tauri app (see "AI providers"
  above), with these details:
  - It is off when `aiEnabled` is false (the panel and the AI commands are
    removed), and with no provider in `aiProviders` it sends nothing.
    Provider settings hold no keys; a key-like field in them is refused.
  - Nothing is sent until the user presses Send. An AI action only fills in
    the message and attaches context. Each attached item shows its size and
    opens a preview of exactly the text that is sent; the panel shows the
    destination and an estimate of the size.
  - The first request to a provider on another computer asks for consent,
    naming the size and the address. The consent is kept in `state.db` per
    provider and origin, so a changed endpoint asks again. Providers on
    `localhost`, `127.0.0.1` or `::1` don't ask.
  - The key is typed into a masked field in a dialog that keeps the
    keyboard while it is open, so it cannot go into a document. It is
    saved with `saras-secrets` (system credential store, bound to the
    endpoint origin), or kept in memory until Saras quits when the store
    is unavailable or the user chooses so. It is read on a background
    thread only for a request, and is never shown, logged or written to
    the settings or `state.db`.
  - An answer changes a document only through a review that shows the
    change as a diff. Apply changes the editor buffer (not the file on
    disk) as one undoable edit, and is refused if the document changed
    while the review was open. Revert in the chat works while the applied
    text is still in place. Code in answers is never run.
- **Terminal.** A shell starts only on Toggle Terminal, New Terminal or
  Run Selected Text, never from a restored session. The program is the
  system default shell, a shell id from the system list, or an absolute
  path in `terminalShell` (a relative path is refused). Programs in the
  terminal cannot read or write the clipboard (OSC 52 is off) and their
  colour and size queries are not answered. Every shell is killed when the
  window closes.
- **Git.** The same rules as the Tauri app (see "Git" above): before any
  other command, the repository's local config is read, and a repository
  with risky keys runs no Git command until the user chooses Trust
  Repository. The choice is kept in `state.db`. `gitPath` must be empty
  (find git on PATH) or an absolute path. Fetch, pull and push run only
  when the user asks and can be stopped. Discard asks first and is not
  offered for untracked files, so Saras never deletes a file through Git.
- **Language servers.** A server starts only on "Language Server: Start",
  unless `lspAutoStart` is on. Its program is a name on PATH or an absolute
  path (`lspServers` refuses relative paths). The server runs in the open
  folder (or the file's folder). At most 16 run at once, messages over
  64 MB are refused, and all are killed when the window closes.
  `workspace/applyEdit` is always refused: a server never changes text on
  its own. Hover text is shown as Markdown by the editor; links in it are
  not followed automatically.
- `terminalShell`, `terminalShellArgs`, `gitPath`, `lspServers` and
  `lspAutoStart` are in the user's own settings file; there are no
  per-folder settings, so opening a folder can never choose a program.
- **Markdown preview, diagrams and boards.** Drawn natively; there is no
  webview and no script engine. A preview never fetches anything: images
  are not loaded (their alt text is shown), links are shown but not
  followed, and raw HTML is shown as text. Mermaid `click`, `href` and
  callback lines are ignored, and exported SVG files have no scripts or
  links; their text is escaped. Diagram sources over 256 KB are refused,
  and node, edge and participant counts are capped, so a hostile diagram
  can't make the layout run for long.
- Board files are checked before use: the type and version, every number
  (finite and within ±1,000,000), sizes, at most 20,000 elements, 10,000
  points per line, 500,000 points in all, 10,000 characters of text, and
  32 MB per file. A board that fails is shown as its JSON text with the
  reason; nothing is half loaded. Board edits go into the tab's text, so
  saves use the same atomic write and conflict check as other files.
- The `SARAS_PERF` log has the same format and rules as the Tauri app's:
  timings only, never paths or contents.

## Reporting a vulnerability

Please report security issues privately via GitHub's
"Report a vulnerability" (security advisories) on this repository rather
than in a public issue.

## Start-up timing log

`SARAS_PERF` turns on a start-up timing log (see
[PERFORMANCE.md](PERFORMANCE.md)). Each line holds only the process id,
a mark name from a fixed list, and milliseconds since `main`; no file
paths, file names or document contents. The front-end can add only its
own three marks through `perf_mark`: the argument is an enum, so any other
text is rejected before it reaches the log. The log is written to stderr
or to the file named by the variable, which is chosen by whoever starts
the process.
