# Desktop IPC API

The UI talks to the Rust side only through the Tauri commands below. Each
one is declared in `apps/desktop/src-tauri/build.rs` and allowed in
`capabilities/main.json`. TypeScript wrappers live in
`apps/desktop/src/ipc/client.ts`. The types come from
`@saras/shared-types`, which is generated from the Rust definitions.

Every command is async and fails with a `CommandError`:

```ts
type CommandError = { kind: ErrorKind; message: string };
type ErrorKind =
  | "notFound" | "alreadyExists" | "permissionDenied" | "accessNotGranted"
  | "invalidPath" | "invalidInput" | "conflict" | "tooLarge" | "binary"
  | "unencodable" | "io" | "database" | "unavailable" | "tool" | "internal";
```

**Access column:** *granted* means the path must be a granted file or lie
inside a granted folder (see [SECURITY.md](SECURITY.md)). *In root* means it
must lie inside a granted workspace folder; a single granted file is not
enough.

## Startup

| Command | Arguments | Returns | Notes |
|---|---|---|---|
| `bootstrap` | – | `Bootstrap` | Global settings, user keybindings, session, recovery entries, recent folders and files, platform, path separator, the paths named on the command line (`startup`: already granted, plus the refused ones with a reason; returned to the first call only), and whether the `SARAS_PERF` timing log is on. One round trip at startup. |
| `perf_mark` | `mark: PerfMark` | – | Adds a front-end mark (`first-paint`, `ready`, `files-painted`) to the timing log. Any other value is rejected or ignored; nothing is written when the log is off. |

## Files

| Command | Arguments | Returns | Access |
|---|---|---|---|
| `open_file_dialog` | – | `string[]` | Native dialog; the chosen files are granted. |
| `save_as_dialog` | `suggestedName?`, `directory?` | `string \| null` | Native dialog; the chosen path is granted. |
| `read_text_file` | `path`, `encoding?`, `maxBytes?` | `TextDocument` | granted |
| `write_text_file` | `path`, `request: WriteRequest` | `FileStamp` | granted |
| `stat_file` | `path` | `FileStamp \| null` | granted. `null` if the file no longer exists. |

`read_text_file` fails with `binary` for binary content and `tooLarge`
above `maxBytes` (default 32 MiB). Passing `encoding` forces a decoding
("Reopen with Encoding").

`WriteRequest`:

```ts
{
  content: string;          // LF-normalised editor text
  encoding: TextEncoding;
  hasBom: boolean;
  lineEnding: "lf" | "crlf" | "cr";
  expected?: FileStamp;     // stamp from the last read or save
  overwrite: boolean;       // true only after the user confirmed
}
```

If `expected` is set and the file on disk differs, the command fails with
`conflict` unless `overwrite` is true. Text that the chosen encoding cannot
represent fails with `unencodable`.

## Workspace

| Command | Arguments | Returns | Access |
|---|---|---|---|
| `open_folder_dialog` | – | `WorkspaceInfo \| null` | Native dialog; grants the folder and starts its watcher. |
| `open_recent_folder` | `path` | `WorkspaceInfo` | Only folders already in the recent list. |
| `close_folder` | `root` | – | Revokes the grant and stops the watcher. |
| `list_dir` | `path` | `DirEntry[]` | granted. Folders first, natural sort. |
| `list_workspace_files` | `root`, `includeHidden` | `FileIndex` | granted. Respects `.gitignore`. Limited to 200,000 files (`truncated` is set when the limit is hit). |
| `create_file` | `path` | `string` | in root. Fails with `alreadyExists` rather than overwriting. |
| `create_dir` | `path` | `string` | in root |
| `rename_path` | `from`, `to` | `string` | in root (both). Never replaces an existing target. |
| `delete_path` | `path`, `toTrash` | – | in root. The UI uses the trash unless the `files.deleteToTrash` setting is off. |

## Search

| Command | Arguments | Returns | Access |
|---|---|---|---|
| `search_workspace` | `root`, `query: SearchQuery`, `overrides: SearchOverride[]`, `searchId`, `onEvent: Channel<SearchEvent>` | `SearchSummary` | granted folder. Matches stream as `{ kind: "files", files: FileMatches[] }` batches (every 60 ms or 200 files). Starting a search cancels the previous one. `overrides` gives the text of open documents to search instead of the file on disk; paths that are not granted are ignored. Lines are 1-based, columns are UTF-16 units. |
| `cancel_search` | `searchId` | – | Stops that search at the next file. |
| `replace_in_files` | `query` (with `replacement`), `files: ReplaceFile[]` | `ReplaceResult[]` | granted, each file. A file is rewritten only if its stamp still matches the one from the search; otherwise the outcome is `changed`. Files with mixed line endings or undecodable bytes are `unsafe` and left alone. |

`SearchQuery`: `pattern`, `isRegex`, `caseSensitive`, `wholeWord`,
`include` / `exclude` (gitignore-syntax globs), `useIgnoreFiles`,
`includeHidden`, `replacement` (in regex mode `$1` and `${name}` insert
groups), `maxResults`, `maxFileBytes`. Patterns use the Rust `regex`
syntax; they are limited to 10,000 bytes and 16 MB compiled.

## Storage

| Command | Arguments | Returns | Notes |
|---|---|---|---|
| `get_settings` | `scope` | `object \| null` | Scopes: `"global"` (user settings), `"workspace:<folder>"` (overrides for a folder), `"keybindings"` (`{ version, bindings }`). |
| `put_settings` | `scope`, `value` | – | Must be a JSON object, at most 1 MB. |
| `save_session` | `session` | – | Opaque JSON written by the UI. |
| `list_recent` | `kind: "file" \| "folder"`, `limit?` | `RecentPath[]` | Newest first. Default limit 30, maximum 100. |
| `remove_recent` | `path` | – | Also stops it being re-granted at startup. |
| `put_recovery` | `entry: RecoveryEntry` | – | Hot-exit content, at most 64 MB. |
| `delete_recovery` | `docId` | – | |

## Large files and bytes

| Command | Arguments | Returns | Access |
|---|---|---|---|
| `inspect_file` | `path` | `FileInspection` | granted. Size, detected encoding and BOM, line endings and binary check, from a bounded sample. |
| `read_bytes` | `path`, `offset`, `length` | raw bytes (`ArrayBuffer`) | granted. At most 1 MB per call; used by the hex viewer. |
| `large_open` | `path`, `onProgress: Channel<IndexProgress>` | `LargeOpened` | granted. Returns the first lines at once and indexes line starts in the background. |
| `large_read` | `id`, `start`, `count` | `LinesChunk` | Lines by number, from the index. |
| `large_replace` | `id`, `start`, `deleteCount`, `lines` | `LineEditOutcome` | Line-level edit kept in memory (piece table). |
| `large_save` | `id`, `target?`, `onProgress` | `LargeFileInfo` | Streams to a temporary file and replaces the target atomically; refuses if the file changed on disk. `target` must be granted. |
| `large_search` | `id`, `query: LargeSearchQuery`, `onEvent` | `LargeSearchSummary` | Searches a snapshot; results stream in batches. |
| `large_cancel` / `large_close` | `id` | – | Cancels indexing, search or save; closes the file. |

## Terminal

| Command | Arguments | Returns | Notes |
|---|---|---|---|
| `list_shells` | – | `ShellProfile[]` | Shells found on the system, default first. |
| `terminal_spawn` | `request: TerminalSpawn`, `onEvent: Channel<TerminalEvent>` | `TerminalInfo` | Starts a shell in a PTY. `cwd` must be granted; a custom `program` must be an absolute path to a file. Output arrives as `data` events (UTF-8, decoded incrementally), then `exit`. |
| `terminal_write` | `id`, `data` | – | Input as typed. |
| `terminal_resize` | `id`, `cols`, `rows` | – | |
| `terminal_kill` | `id` | – | All shells are also killed when the window closes. |

## Git

All commands take the repository `root`, which must be granted, and fail
with `permissionDenied` while the repository is untrusted (see
[SECURITY.md](SECURITY.md#git)). Paths are relative to the root.

| Command | Arguments | Returns | Notes |
|---|---|---|---|
| `git_locate` | `customPath?` | `GitInfo` | Finds `git` and its version, or reports it unavailable. |
| `git_open` / `git_close` | `path`, `customPath?` / `root` | `GitRepoInfo \| null` | Finds the repository containing a folder and whether it needs trust. |
| `git_trust` | `root` | – | Records the user's decision natively. |
| `git_status` | `root` | `GitStatus` | Branch, upstream, ahead/behind, operation in progress, changes (porcelain v2). |
| `git_file` | `root`, `rev?`, `path` | `GitFileContent` | File at a revision, or in the index when `rev` is null; decoded like the editor. |
| `git_index_ids` | `root`, `paths` | `{ [path]: blobId }` | For gutter change markers. |
| `git_stage` / `git_unstage` | `root`, `paths` | – | |
| `git_discard` | `root`, `tracked`, `untracked` | – | The UI always confirms first; untracked files go to the trash. |
| `git_commit` | `root`, `message`, `amend`, `signoff` | `GitCommit` | |
| `git_head_message` | `root` | `string` | For amend. |
| `git_log` | `root`, `path?`, `skip`, `limit` | `GitCommit[]` | `--follow` for a single file. |
| `git_commit_files` | `root`, `hash` | `GitCommitFile[]` | |
| `git_branches` / `git_remotes` | `root` | `GitBranch[]` / `string[]` | |
| `git_checkout` | `root`, `name`, `remote` | – | |
| `git_create_branch` | `root`, `name` | – | |
| `git_remote` | `root`, `op: "fetch" \| "pull" \| "push"`, `setUpstream?`, `opId` | `GitOutput` | Cancellable with `git_cancel(opId)`; never prompts in the terminal (`GIT_TERMINAL_PROMPT=0`). |

## Language servers

| Command | Arguments | Returns | Notes |
|---|---|---|---|
| `lsp_resolve` | `commands` | `ResolvedProgram[]` | Which server programs exist on `PATH` (for the install hints). |
| `lsp_start` | `command`, `args`, `root`, `onEvent: Channel<LspEvent>` | `id` | `root` must be a granted folder. JSON-RPC messages arrive as `message` events, then `exit`. At most 16 servers. |
| `lsp_send` | `id`, `message` | – | One JSON-RPC message; framing is done natively. |
| `lsp_stop` | `id` | – | `shutdown`/`exit`, then kill after a timeout. |
| `lsp_log` | `id` | `string` | Tail of the server's stderr. |

## Tools

| Command | Arguments | Returns | Notes |
|---|---|---|---|
| `tools_hash_text` | `text`, `algorithms` | `HashResult[]` | UTF-8 bytes of `text`. |
| `tools_hash_file` | `path`, `algorithms`, `opId`, `onProgress: Channel<HashProgress>` | `FileHashes` | granted. Streams the file in 1 MB chunks; `cancelled` is set when stopped with `tools_cancel(opId)`. |
| `tools_cancel` | `opId` | – | |

`HashAlgorithm` is `"md5" | "sha1" | "sha256" | "sha384" | "sha512"`;
each `HashResult` carries `insecure: true` for MD5 and SHA-1.

## AI

The UI never receives a key: it can store one, delete it and ask where it
is. `provider` is the provider's id (`[A-Za-z0-9_-]{1,64}`); it names the
credential-store entry `ai:<provider>`.

| Command | Arguments | Returns | Notes |
|---|---|---|---|
| `ai_keychain_status` | – | `KeychainStatus { available, message }` | Whether the OS credential store works. |
| `ai_key_status` | `provider` | `KeyStatus { location, origin }` | `location` is `keychain`, `session` or null; `origin` is the endpoint origin the key is bound to. |
| `ai_set_key` | `provider`, `endpoint`, `key`, `location` | – | Stores the key for `endpoint`'s origin (http/https only, at most 4096 bytes). `session` keeps it in memory until exit. |
| `ai_delete_key` | `provider` | – | Removes the key from the store and from memory. |
| `ai_chat` | `provider`, `config: ProviderConfig`, `messages: ChatMessage[]`, `requestId`, `onEvent: Channel<ChatEvent>` | `AiReply` | `{ status: "done", outcome: ChatOutcome }` or `{ status: "failed", error: AiError }`. Text arrives as `ChatEvent::Delta` while streaming. A key bound to another origin is refused (`config` error) and nothing is sent. |
| `ai_cancel` | `requestId` | – | Stops a running `ai_chat`; its outcome has `cancelled: true` and the text so far. |
| `ai_list_models` | `provider`, `config` | `{ Ok: string[] } \| { Err: AiError }` | The provider's model list. |

`ProviderConfig { kind, endpoint, model, temperature, maxTokens,
timeoutSecs, stream }`: `kind` is `openAi`, `anthropic`, `gemini`,
`ollama` or `openAiCompatible`; an empty `endpoint` means the kind's
default. `AiError { kind, message, status }` with `kind` one of `config`,
`auth`, `rateLimited`, `notFound`, `badRequest`, `server`, `network`,
`timeout`, `protocol`; messages never contain the key.

## Export

Binary bodies travel as the raw IPC request body, with parameters in
percent-encoded `x-saras-*` headers.

| Command | Arguments | Returns | Notes |
|---|---|---|---|
| `export_dialog` | `suggestedName`, `directory`, `filterName`, `extensions` | `string \| null` | Native save dialog with one file-type filter. The chosen path is granted. |
| `write_binary_file` | body: bytes; header `x-saras-path` | – | granted. Atomic write, at most 256 MB. |
| `export_pdf` | body: PNG bytes; headers `x-saras-path`, `x-saras-width`, `x-saras-height` (points), `x-saras-title` | – | granted. Wraps the image in a one-page PDF (`saras-tools::pdf`), keeping transparency. |

## Events (Rust → UI)

| Event | Payload | When |
|---|---|---|
| `workspace-changed` | `ChangeBatch { root, paths, rescan }` | Debounced (150 ms) filesystem changes under an open folder. `rescan` means events were lost and the UI should refresh everything. |
| `open-paths` | `DroppedPath[]` (`{ path, isDirectory }`) | Files or folders dropped on the window. They are already granted. |
