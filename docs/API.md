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
  | "unencodable" | "io" | "database" | "internal";
```

**Access column:** *granted* means the path must be a granted file or lie
inside a granted folder (see [SECURITY.md](SECURITY.md)). *In root* means it
must lie inside a granted workspace folder; a single granted file is not
enough.

## Startup

| Command | Arguments | Returns | Notes |
|---|---|---|---|
| `bootstrap` | – | `Bootstrap` | Global settings, user keybindings, session, recovery entries, recent folders and files, platform, path separator. One round trip at startup. |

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

## Events (Rust → UI)

| Event | Payload | When |
|---|---|---|
| `workspace-changed` | `ChangeBatch { root, paths, rescan }` | Debounced (150 ms) filesystem changes under an open folder. `rescan` means events were lost and the UI should refresh everything. |
| `open-paths` | `DroppedPath[]` (`{ path, isDirectory }`) | Files or folders dropped on the window. They are already granted. |
