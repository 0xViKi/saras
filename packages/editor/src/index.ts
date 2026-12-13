export { DEFAULT_EDITOR_OPTIONS, type EditorOptions } from "./options";
export { createEditorState, reconfigure, setLanguage, type CreateStateArgs } from "./setup";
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
  EditorState,
  EditorSelection,
  Text,
  type ChangeSpec,
  type Extension,
  type TransactionSpec,
} from "@codemirror/state";
export { gotoLine, openSearchPanel } from "@codemirror/search";
