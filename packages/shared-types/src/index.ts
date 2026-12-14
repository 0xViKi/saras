/**
 * IPC contract between the Rust back-end and the TypeScript front-ends.
 * Everything under `generated/` is produced by ts-rs from the Rust types
 * (`pnpm gen:types`); do not edit it by hand.
 */
export type { Bootstrap } from "./generated/Bootstrap";
export type { ChangeBatch } from "./generated/ChangeBatch";
export type { CommandError } from "./generated/CommandError";
export type { DirEntry } from "./generated/DirEntry";
export type { DroppedPath } from "./generated/DroppedPath";
export type { EntryKind } from "./generated/EntryKind";
export type { ErrorKind } from "./generated/ErrorKind";
export type { FileIndex } from "./generated/FileIndex";
export type { FileMatches } from "./generated/FileMatches";
export type { FileStamp } from "./generated/FileStamp";
export type { LineEnding } from "./generated/LineEnding";
export type { PerfMark } from "./generated/PerfMark";
export type { RefusedPath } from "./generated/RefusedPath";
export type { StartupPaths } from "./generated/StartupPaths";
export type { RecentKind } from "./generated/RecentKind";
export type { RecentPath } from "./generated/RecentPath";
export type { RecoveryEntry } from "./generated/RecoveryEntry";
export type { ReplaceFile } from "./generated/ReplaceFile";
export type { ReplaceOutcome } from "./generated/ReplaceOutcome";
export type { ReplaceResult } from "./generated/ReplaceResult";
export type { SearchEvent } from "./generated/SearchEvent";
export type { SearchMatch } from "./generated/SearchMatch";
export type { SearchOverride } from "./generated/SearchOverride";
export type { SearchQuery } from "./generated/SearchQuery";
export type { SearchSummary } from "./generated/SearchSummary";
export type { TextDocument } from "./generated/TextDocument";
export type { TextEncoding } from "./generated/TextEncoding";
export type { WorkspaceInfo } from "./generated/WorkspaceInfo";
export type { WriteRequest } from "./generated/WriteRequest";

import type { TextEncoding } from "./generated/TextEncoding";
import type { LineEnding } from "./generated/LineEnding";

export const ENCODING_LABELS: Record<TextEncoding, string> = {
  utf8: "UTF-8",
  utf16le: "UTF-16 LE",
  utf16be: "UTF-16 BE",
  windows1252: "Windows-1252",
  "shift-jis": "Shift_JIS",
  "euc-jp": "EUC-JP",
  gbk: "GBK",
  big5: "Big5",
  "euc-kr": "EUC-KR",
  windows1251: "Windows-1251",
  "koi8-r": "KOI8-R",
};

export const LINE_ENDING_LABELS: Record<LineEnding, string> = {
  lf: "LF",
  crlf: "CRLF",
  cr: "CR",
};
export type { ShellProfile } from "./generated/ShellProfile";
export type { TerminalEvent } from "./generated/TerminalEvent";
export type { TerminalExit } from "./generated/TerminalExit";
export type { TerminalInfo } from "./generated/TerminalInfo";
export type { TerminalSpawn } from "./generated/TerminalSpawn";
export type { FileInspection } from "./generated/FileInspection";
export type { IndexProgress } from "./generated/IndexProgress";
export type { LargeFileInfo } from "./generated/LargeFileInfo";
export type { LargeLine } from "./generated/LargeLine";
export type { LargeMatch } from "./generated/LargeMatch";
export type { LargeOpened } from "./generated/LargeOpened";
export type { LargeSearchBatch } from "./generated/LargeSearchBatch";
export type { LargeSearchQuery } from "./generated/LargeSearchQuery";
export type { LargeSearchSummary } from "./generated/LargeSearchSummary";
export type { LinesChunk } from "./generated/LinesChunk";
export type { SaveProgress } from "./generated/SaveProgress";
export type { LineEditOutcome } from "./generated/LineEditOutcome";

// Git
export type { GitBranch } from "./generated/GitBranch";
export type { GitChange } from "./generated/GitChange";
export type { GitCommit } from "./generated/GitCommit";
export type { GitCommitFile } from "./generated/GitCommitFile";
export type { GitFileContent } from "./generated/GitFileContent";
export type { GitFileState } from "./generated/GitFileState";
export type { GitInfo } from "./generated/GitInfo";
export type { GitOperation } from "./generated/GitOperation";
export type { GitOutput } from "./generated/GitOutput";
export type { GitRemoteOp } from "./generated/GitRemoteOp";
export type { GitRepoInfo } from "./generated/GitRepoInfo";
export type { GitStatus } from "./generated/GitStatus";

// Language servers
export type { LspEvent } from "./generated/LspEvent";
export type { ResolvedProgram } from "./generated/ResolvedProgram";

// Developer tools
export type { FileHashes } from "./generated/FileHashes";
export type { HashAlgorithm } from "./generated/HashAlgorithm";
export type { HashProgress } from "./generated/HashProgress";
export type { HashResult } from "./generated/HashResult";

// AI assistant
export type { AiError } from "./generated/AiError";
export type { AiErrorKind } from "./generated/AiErrorKind";
export type { AiReply } from "./generated/AiReply";
export type { ChatEvent } from "./generated/ChatEvent";
export type { ChatMessage } from "./generated/ChatMessage";
export type { ChatOutcome } from "./generated/ChatOutcome";
export type { KeyLocation } from "./generated/KeyLocation";
export type { KeyStatus } from "./generated/KeyStatus";
export type { KeychainStatus } from "./generated/KeychainStatus";
export type { ProviderConfig } from "./generated/ProviderConfig";
export type { ProviderKind } from "./generated/ProviderKind";
export type { Role } from "./generated/Role";
export type { Usage } from "./generated/Usage";
