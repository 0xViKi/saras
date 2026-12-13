/**
 * Typed wrappers for every native command. This is the only module that
 * calls `invoke`; the rest of the app depends on these signatures, which
 * mirror the Rust handlers in `src-tauri/src/commands`.
 */
import { Channel, invoke } from "@tauri-apps/api/core";
import type {
  Bootstrap,
  DirEntry,
  FileIndex,
  FileStamp,
  RecentKind,
  RecentPath,
  RecoveryEntry,
  ReplaceFile,
  ReplaceResult,
  SearchEvent,
  SearchOverride,
  SearchQuery,
  SearchSummary,
  ShellProfile,
  TerminalEvent,
  TerminalInfo,
  TerminalSpawn,
  TextDocument,
  TextEncoding,
  WorkspaceInfo,
  WriteRequest,
} from "@saras/shared-types";
import { AppError } from "./errors";

export const isNativeShell = (): boolean => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isNativeShell()) {
    throw new AppError("unavailable", "This build of Saras must run inside the desktop application.");
  }
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    throw AppError.from(err);
  }
}

export const ipc = {
  bootstrap: () => call<Bootstrap>("bootstrap"),

  // Workspace
  openFolderDialog: () => call<WorkspaceInfo | null>("open_folder_dialog"),
  openRecentFolder: (path: string) => call<WorkspaceInfo>("open_recent_folder", { path }),
  closeFolder: (root: string) => call<void>("close_folder", { root }),
  listDir: (path: string) => call<DirEntry[]>("list_dir", { path }),
  createFile: (path: string) => call<string>("create_file", { path }),
  createDir: (path: string) => call<string>("create_dir", { path }),
  renamePath: (from: string, to: string) => call<string>("rename_path", { from, to }),
  deletePath: (path: string, toTrash: boolean) => call<void>("delete_path", { path, toTrash }),
  listWorkspaceFiles: (root: string, includeHidden: boolean) =>
    call<FileIndex>("list_workspace_files", { root, includeHidden }),

  // Search
  searchWorkspace: (
    root: string,
    query: SearchQuery,
    overrides: SearchOverride[],
    searchId: number,
    onEvent: (e: SearchEvent) => void,
  ) => {
    const channel = new Channel<SearchEvent>();
    channel.onmessage = onEvent;
    return call<SearchSummary>("search_workspace", { root, query, overrides, searchId, onEvent: channel });
  },
  cancelSearch: (searchId: number) => call<void>("cancel_search", { searchId }),
  replaceInFiles: (query: SearchQuery, files: ReplaceFile[]) =>
    call<ReplaceResult[]>("replace_in_files", { query, files }),

  // Terminal
  listShells: () => call<ShellProfile[]>("list_shells"),
  terminalSpawn: (request: TerminalSpawn, onEvent: (e: TerminalEvent) => void) => {
    const channel = new Channel<TerminalEvent>();
    channel.onmessage = onEvent;
    return call<TerminalInfo>("terminal_spawn", { request, onEvent: channel });
  },
  terminalWrite: (id: number, data: string) => call<void>("terminal_write", { id, data }),
  terminalResize: (id: number, cols: number, rows: number) => call<void>("terminal_resize", { id, cols, rows }),
  terminalKill: (id: number) => call<void>("terminal_kill", { id }),

  // Files
  openFileDialog: () => call<string[]>("open_file_dialog"),
  saveAsDialog: (suggestedName?: string, directory?: string) =>
    call<string | null>("save_as_dialog", { suggestedName, directory }),
  readTextFile: (path: string, encoding?: TextEncoding) => call<TextDocument>("read_text_file", { path, encoding }),
  writeTextFile: (path: string, request: WriteRequest) => call<FileStamp>("write_text_file", { path, request }),
  statFile: (path: string) => call<FileStamp | null>("stat_file", { path }),

  // Local store
  getSettings: (scope: string) => call<Record<string, unknown> | null>("get_settings", { scope }),
  putSettings: (scope: string, value: Record<string, unknown>) => call<void>("put_settings", { scope, value }),
  saveSession: (session: object) => call<void>("save_session", { session }),
  listRecent: (kind: RecentKind, limit?: number) => call<RecentPath[]>("list_recent", { kind, limit }),
  removeRecent: (path: string) => call<void>("remove_recent", { path }),
  putRecovery: (entry: RecoveryEntry) => call<void>("put_recovery", { entry }),
  deleteRecovery: (docId: string) => call<void>("delete_recovery", { docId }),
};

export type Ipc = typeof ipc;
