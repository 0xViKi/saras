# Security model

## Threat model

The editor opens files that the user does not control: cloned
repositories, downloads, logs. The main risk is content that escapes the
webview, such as a crafted file or a future bug in a dependency. Saras
reduces this by limiting what the webview can do, even if it were fully
compromised:

1. It can only call the commands listed in [API.md](API.md).
2. Those commands only touch paths the user explicitly chose.
3. It cannot load remote code or reach the network.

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
- `withGlobalTauri` is off, and `freezePrototype` is on.
- Content Security Policy: `default-src 'self'`, `script-src 'self'`
  (no `eval`, no inline scripts), `connect-src` limited to the IPC
  endpoint, and `object-src`, `frame-src`, `base-uri` and `form-action`
  set to `'none'`. `style-src` allows `'unsafe-inline'` because CodeMirror
  injects style elements at runtime.
- Fonts are bundled (`@fontsource-variable`); nothing is fetched at
  runtime.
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

## Untrusted content in tools

- **Markdown preview** renders with `marked`, then through Saras's HTML
  sanitizer: raw HTML is escaped, images are shown as their alt text,
  links are inert text, and only a short allow-list of elements and
  attributes survives. Nothing in a preview can load a resource or run
  script (the CSP would also block both).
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
No secrets are stored yet. Later phases will store API keys and
tokens in the OS keychain (Windows Credential Manager, Secret Service on
Linux), never in SQLite or settings.

## Reporting a vulnerability

Please report security issues privately via GitHub's
"Report a vulnerability" (security advisories) on this repository rather
than in a public issue.
