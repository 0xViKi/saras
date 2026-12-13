/** Editor behaviour options. Every field can change at runtime without
 *  recreating the editor (see `reconfigure`). */
export interface EditorOptions {
  tabSize: number;
  insertSpaces: boolean;
  lineNumbers: "on" | "off" | "relative";
  wordWrap: boolean;
  highlightActiveLine: boolean;
  bracketMatching: boolean;
  /** Close brackets and quotes automatically. */
  autoCloseBrackets: boolean;
  /** Re-indent when typing and keep indentation on Enter. */
  autoIndent: boolean;
  /** Show whitespace: none, trailing only, or all. */
  renderWhitespace: "none" | "trailing" | "all";
  foldGutter: boolean;
  indentGuides: boolean;
  /** Highlight the indentation guide of the block holding the cursor. */
  activeIndentGuide: boolean;
  /** Columns at which to draw vertical rulers. */
  rulers: number[];
  minimap: boolean;
  cursorStyle: "line" | "block" | "underline";
  cursorBlinking: boolean;
  /** Master switch for completion suggestions. */
  autocomplete: boolean;
  /** Open suggestions while typing (otherwise only on Ctrl+Space). */
  suggestOnType: boolean;
  /** Delay in ms before suggestions open while typing. */
  suggestDelay: number;
  /** Accept the selected suggestion with Enter (Tab always accepts). */
  acceptSuggestionOnEnter: boolean;
  /** Suggest words that occur in the document. */
  wordBasedSuggestions: boolean;
  /** Suggest snippets for the document's language. */
  snippetSuggestions: boolean;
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
  autoIndent: true,
  renderWhitespace: "trailing",
  foldGutter: true,
  indentGuides: true,
  activeIndentGuide: true,
  rulers: [],
  minimap: false,
  cursorStyle: "line",
  cursorBlinking: true,
  autocomplete: true,
  suggestOnType: true,
  suggestDelay: 80,
  acceptSuggestionOnEnter: true,
  wordBasedSuggestions: true,
  snippetSuggestions: true,
  readOnly: false,
};

/** Parse a ruler list such as "80, 120". Invalid entries are dropped. */
export function parseRulers(text: string): number[] {
  const out = new Set<number>();
  for (const part of text.split(/[\s,;]+/)) {
    if (!part) continue;
    const n = Number(part);
    if (Number.isInteger(n) && n > 0 && n <= 1000) out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}
