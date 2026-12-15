/**
 * Typed wrappers for every native command. This is the only module that
 * calls `invoke`; the rest of the app depends on these signatures, which
 * mirror the Rust handlers in `src-tauri/src/commands`.
 */
import { Channel, invoke } from "@tauri-apps/api/core";
import type {
  AiError,
  AiReply,
  ChatEvent,
  ChatMessage,
  KeyLocation,
  KeyStatus,
  KeychainStatus,
  ProviderConfig,
  FileHashes,
  HashAlgorithm,
  HashProgress,
  HashResult,
  Bootstrap,
  PerfMark,
  DirEntry,
  FileIndex,
  FileInspection,
  GitBranch,
  GitCommit,
  GitCommitFile,
  GitFileContent,
  GitInfo,
  GitOutput,
  GitRemoteOp,
  GitRepoInfo,
  GitStatus,
  LspEvent,
  ResolvedProgram,
  IndexProgress,
  LargeFileInfo,
  LargeOpened,
  LargeSearchBatch,
  LargeSearchQuery,
  LargeSearchSummary,
  LineEditOutcome,
  LinesChunk,
  SaveProgress,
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

async function call<T>(cmd: string, args?: Record<string, unknown> | Uint8Array, headers?: Record<string, string>): Promise<T> {
  if (!isNativeShell()) {
    throw new AppError("unavailable", "This build of Saras must run inside the desktop application.");
  }
  try {
    return await invoke<T>(cmd, args, headers ? { headers } : undefined);
  } catch (err) {
    throw AppError.from(err);
  }
}

export const ipc = {
  bootstrap: () => call<Bootstrap>("bootstrap"),
  perfMark: (mark: PerfMark) => call<void>("perf_mark", { mark }),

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
  readTextFile: (path: string, encoding?: TextEncoding, maxBytes?: number) =>
    call<TextDocument>("read_text_file", { path, encoding, maxBytes }),

  // Large files and bytes
  largeOpen: (path: string, onProgress: (p: IndexProgress) => void) => {
    const channel = new Channel<IndexProgress>();
    channel.onmessage = onProgress;
    return call<LargeOpened>("large_open", { path, onProgress: channel });
  },
  largeRead: (id: number, start: number, count: number) => call<LinesChunk>("large_read", { id, start, count }),
  largeReplace: (id: number, start: number, deleteCount: number, lines: string[]) =>
    call<LineEditOutcome>("large_replace", { id, start, deleteCount, lines }),
  largeSave: (id: number, target: string | null, onProgress: (p: SaveProgress) => void) => {
    const channel = new Channel<SaveProgress>();
    channel.onmessage = onProgress;
    return call<LargeFileInfo>("large_save", { id, target, onProgress: channel });
  },
  largeSearch: (id: number, query: LargeSearchQuery, onBatch: (b: LargeSearchBatch) => void) => {
    const channel = new Channel<LargeSearchBatch>();
    channel.onmessage = onBatch;
    return call<LargeSearchSummary>("large_search", { id, query, onEvent: channel });
  },
  largeCancel: (id: number) => call<void>("large_cancel", { id }),
  largeClose: (id: number) => call<void>("large_close", { id }),
  readBytes: (path: string, offset: number, length: number) => call<ArrayBuffer>("read_bytes", { path, offset, length }),
  inspectFile: (path: string) => call<FileInspection>("inspect_file", { path }),
  writeTextFile: (path: string, request: WriteRequest) => call<FileStamp>("write_text_file", { path, request }),
  statFile: (path: string) => call<FileStamp | null>("stat_file", { path }),

  // Git
  gitLocate: (customPath?: string) => call<GitInfo>("git_locate", { customPath }),
  gitOpen: (path: string, customPath?: string) => call<GitRepoInfo | null>("git_open", { path, customPath }),
  gitTrust: (root: string) => call<void>("git_trust", { root }),
  gitClose: (root: string) => call<void>("git_close", { root }),
  gitStatus: (root: string) => call<GitStatus>("git_status", { root }),
  /** `rev` null: the staged (index) version. */
  gitFile: (root: string, rev: string | null, path: string) => call<GitFileContent>("git_file", { root, rev, path }),
  gitIndexIds: (root: string, paths: string[]) => call<Record<string, string>>("git_index_ids", { root, paths }),
  gitStage: (root: string, paths: string[]) => call<void>("git_stage", { root, paths }),
  gitUnstage: (root: string, paths: string[]) => call<void>("git_unstage", { root, paths }),
  gitDiscard: (root: string, tracked: string[], untracked: string[]) => call<void>("git_discard", { root, tracked, untracked }),
  gitCommit: (root: string, message: string, amend: boolean, signoff: boolean) =>
    call<GitCommit>("git_commit", { root, message, amend, signoff }),
  gitHeadMessage: (root: string) => call<string>("git_head_message", { root }),
  gitLog: (root: string, path: string | null, skip: number, limit: number) => call<GitCommit[]>("git_log", { root, path, skip, limit }),
  gitCommitFiles: (root: string, hash: string) => call<GitCommitFile[]>("git_commit_files", { root, hash }),
  gitBranches: (root: string) => call<GitBranch[]>("git_branches", { root }),
  gitRemotes: (root: string) => call<string[]>("git_remotes", { root }),
  gitCheckout: (root: string, name: string, remote: boolean) => call<void>("git_checkout", { root, name, remote }),
  gitCreateBranch: (root: string, name: string) => call<void>("git_create_branch", { root, name }),
  gitRemote: (root: string, op: GitRemoteOp, setUpstream: string | null, opId: number) =>
    call<GitOutput>("git_remote", { root, op, setUpstream, opId }),
  gitCancel: (opId: number) => call<void>("git_cancel", { opId }),

  // Language servers
  lspResolve: (commands: string[]) => call<ResolvedProgram[]>("lsp_resolve", { commands }),
  lspStart: (command: string, args: string[], root: string, onEvent: (e: LspEvent) => void) => {
    const channel = new Channel<LspEvent>();
    channel.onmessage = onEvent;
    return call<number>("lsp_start", { command, args, root, onEvent: channel });
  },
  lspSend: (id: number, message: string) => call<void>("lsp_send", { id, message }),
  lspStop: (id: number) => call<void>("lsp_stop", { id }),
  lspLog: (id: number) => call<string>("lsp_log", { id }),

  // Developer tools
  hashText: (text: string, algorithms: HashAlgorithm[]) => call<HashResult[]>("tools_hash_text", { text, algorithms }),
  hashFile: (path: string, algorithms: HashAlgorithm[], opId: number, onProgress: (p: HashProgress) => void) => {
    const channel = new Channel<HashProgress>();
    channel.onmessage = onProgress;
    return call<FileHashes>("tools_hash_file", { path, algorithms, opId, onProgress: channel });
  },
  toolsCancel: (opId: number) => call<void>("tools_cancel", { opId }),

  // AI (keys stay native: the UI can only set, delete and ask about them)
  aiKeychainStatus: () => call<KeychainStatus>("ai_keychain_status"),
  aiKeyStatus: (provider: string) => call<KeyStatus>("ai_key_status", { provider }),
  aiSetKey: (provider: string, endpoint: string, key: string, location: KeyLocation) =>
    call<KeyStatus>("ai_set_key", { provider, endpoint, key, location }),
  aiDeleteKey: (provider: string) => call<void>("ai_delete_key", { provider }),
  aiChat: (provider: string, config: ProviderConfig, messages: ChatMessage[], requestId: number, onEvent: (e: ChatEvent) => void) => {
    const channel = new Channel<ChatEvent>();
    channel.onmessage = onEvent;
    return call<AiReply>("ai_chat", { provider, config, messages, requestId, onEvent: channel });
  },
  aiCancel: (requestId: number) => call<void>("ai_cancel", { requestId }),
  aiListModels: async (provider: string, config: ProviderConfig): Promise<{ Ok: string[] } | { Err: AiError }> =>
    call("ai_list_models", { provider, config }),

  // Exports
  exportDialog: (suggestedName: string, directory: string | null, filterName: string, extensions: string[]) =>
    call<string | null>("export_dialog", { suggestedName, directory, filterName, extensions }),
  writeBinaryFile: (path: string, bytes: Uint8Array) => call<void>("write_binary_file", bytes, { "x-saras-path": encodeURIComponent(path) }),
  exportPdf: (path: string, png: Uint8Array, widthPt: number, heightPt: number, title: string) =>
    call<void>("export_pdf", png, {
      "x-saras-path": encodeURIComponent(path),
      "x-saras-width": String(widthPt),
      "x-saras-height": String(heightPt),
      "x-saras-title": encodeURIComponent(title),
    }),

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
