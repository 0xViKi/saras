/** Editor behaviour options. Every field can change at runtime without
 *  recreating the editor (see `reconfigure`). */
export interface EditorOptions {
  tabSize: number;
  insertSpaces: boolean;
  lineNumbers: "on" | "off" | "relative";
  wordWrap: boolean;
  highlightActiveLine: boolean;
  bracketMatching: boolean;
  autoCloseBrackets: boolean;
  /** Show whitespace: none, trailing only, or all. */
  renderWhitespace: "none" | "trailing" | "all";
  foldGutter: boolean;
  autocomplete: boolean;
  readOnly: boolean;
}

export const DEFAULT_EDITOR_OPTIONS: EditorOptions = {
  tabSize: 4,
  insertSpaces: true,
  lineNumbers: "on",
  wordWrap: false,
  highlightActiveLine: true,
  bracketMatching: true,
  autoCloseBrackets: true,
  renderWhitespace: "trailing",
  foldGutter: true,
  autocomplete: true,
  readOnly: false,
};
