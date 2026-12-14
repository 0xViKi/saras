export { DEFAULT_EDITOR_OPTIONS, parseRulers, type EditorOptions } from "./options";
export { createEditorState, reconfigure, setKeyProfile, setLanguage, type CreateStateArgs } from "./setup";
export { hasSnippets, snippetsFor } from "./snippets";
export { snippet, snippetCompletion, type Completion, type CompletionSource } from "@codemirror/autocomplete";
export {
  LANGUAGES,
  PLAIN_TEXT_ID,
  detectLanguage,
  languageById,
  languageNames,
  loadLanguage,
} from "./languages";
export { sarasEditorTheme, sarasHighlightStyle } from "./theme";
// Re-exported so applications depend on this package alone for editing.
export { EditorView, type ViewUpdate } from "@codemirror/view";
export {
  Annotation,
  Compartment,
  EditorState,
  EditorSelection,
  StateEffect,
  Text,
  Transaction,
  ChangeSet,
  type ChangeSpec,
  type Extension,
  type TransactionSpec,
} from "@codemirror/state";
export { gotoLine } from "@codemirror/search";
export {
  closeFind,
  countMatches,
  findMatches,
  findNextMatch,
  findPreviousMatch,
  isFindOpen,
  openFind,
  openReplace,
  queryFor,
  replaceAllMatches,
  replaceNextMatch,
  replacementFor,
  selectAllMatches,
  setFindOptions,
  setFindScope,
  toggleFindInSelection,
  type FindOptions,
  type MatchCount,
} from "./find";
export { EDITOR_COMMANDS, runEditorCommand, type EditorCommandDef } from "./commands";
export { documentSymbols, supportsSymbols, symbolPathAt, type DocSymbol, type SymbolKind } from "./symbols";
export { adjacentBookmark, bookmarkLines, setBookmarksEffect, toggleBookmarkEffect } from "./bookmarks";
export { configureVim, getCM, Vim, vimProfile, type VimHost, type VimMode } from "./vim";
export {
  EMACS_COMMANDS,
  clearKillRing,
  emacsProfile,
  killRingContents,
  markField,
} from "./emacs";
export {
  changeAtCursor,
  changeMarkers,
  diffLines,
  gotoChange,
  lineChanges,
  revertChange,
  setChangeBase,
  type LineChange,
  type LineChangeKind,
} from "./changes";
export { createDiffView, createReviewView, type DiffLayout, type DiffViewArgs, type DiffViewHandle, type ReviewViewArgs, type ReviewViewHandle } from "./diffView";
export * from "./lsp";
