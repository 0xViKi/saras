import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

/**
 * The editor's look is defined entirely with CSS variables set by
 * `@saras/themes`, so switching themes never rebuilds editor state.
 * Font family, size and line height come from `--editor-font-*` variables
 * that the app sets from settings.
 */
export const sarasEditorTheme = EditorView.theme({
  "&": {
    color: "var(--editor-foreground)",
    backgroundColor: "var(--editor-background)",
    height: "100%",
    fontSize: "var(--editor-font-size, 13.5px)",
  },
  ".cm-scroller": {
    fontFamily: "var(--editor-font-family, monospace)",
    lineHeight: "var(--editor-line-height, 1.6)",
    fontVariantLigatures: "var(--editor-ligatures, normal)",
  },
  ".cm-content": { caretColor: "var(--editor-cursor)", padding: "6px 0 40vh" },
  ".cm-cursor, .cm-dropCursor": { borderLeft: "2px solid var(--editor-cursor)" },
  "&.cm-cursorStyle-block .cm-cursor": {
    borderLeft: "none",
    width: "1ch",
    backgroundColor: "var(--editor-cursor)",
    opacity: "0.55",
  },
  "&.cm-cursorStyle-underline .cm-cursor": {
    borderLeft: "none",
    width: "1ch",
    borderBottom: "2px solid var(--editor-cursor)",
  },
  ".cm-saras-minimap": { backgroundColor: "var(--editor-background)" },
  ".cm-minimap-gutter": { borderLeft: "1px solid var(--ui-border)" },
  ".cm-minimap-overlay": { backgroundColor: "var(--editor-selection-inactive)" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground": {
    backgroundColor: "var(--editor-selection)",
  },
  ".cm-selectionBackground": { backgroundColor: "var(--editor-selection-inactive)" },
  ".cm-content ::selection": { backgroundColor: "transparent" },
  ".cm-activeLine": { backgroundColor: "var(--editor-active-line)" },
  ".cm-gutters": {
    backgroundColor: "var(--editor-background)",
    color: "var(--editor-gutter-text)",
    border: "none",
    paddingLeft: "6px",
  },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 12px 0 8px", minWidth: "36px" },
  ".cm-activeLineGutter": {
    backgroundColor: "transparent",
    color: "var(--editor-gutter-active-text)",
  },
  ".cm-foldGutter .cm-gutterElement": { color: "var(--editor-gutter-text)", cursor: "pointer" },
  ".cm-foldPlaceholder": {
    backgroundColor: "var(--ui-accent-soft)",
    color: "var(--ui-text-muted)",
    border: "none",
    borderRadius: "4px",
    padding: "0 6px",
  },
  "&.cm-focused .cm-matchingBracket": {
    backgroundColor: "var(--editor-matching-bracket)",
    outline: "none",
  },
  ".cm-nonmatchingBracket": { color: "var(--ui-danger)" },
  ".cm-searchMatch": {
    backgroundColor: "var(--editor-search-match)",
    borderRadius: "2px",
  },
  ".cm-searchMatch.cm-searchMatch-selected": {
    backgroundColor: "var(--editor-search-match)",
    outline: "1px solid var(--ui-warning)",
  },
  ".cm-selectionMatch": { backgroundColor: "var(--editor-selection-inactive)" },
  ".cm-highlightSpace": {
    backgroundImage: "radial-gradient(circle at 50% 55%, var(--editor-whitespace) 15%, transparent 16%)",
  },
  ".cm-highlightTab": {
    backgroundImage: "none",
    position: "relative",
  },
  ".cm-trailingSpace": { backgroundColor: "color-mix(in srgb, var(--ui-danger) 22%, transparent)" },
  ".cm-tooltip": {
    backgroundColor: "var(--ui-elevated)",
    color: "var(--ui-text)",
    border: "1px solid var(--ui-border-strong)",
    borderRadius: "8px",
    boxShadow: "var(--ui-shadow)",
    overflow: "hidden",
  },
  ".cm-tooltip-autocomplete > ul": { fontFamily: "var(--editor-font-family)", maxHeight: "18em" },
  ".cm-tooltip-autocomplete > ul > li": { padding: "3px 10px !important" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "var(--ui-accent-soft)",
    color: "var(--ui-text)",
  },
  ".cm-completionMatchedText": { textDecoration: "none", color: "var(--ui-accent)", fontWeight: "600" },
  ".cm-panels": {
    backgroundColor: "var(--ui-panel)",
    color: "var(--ui-text)",
    fontFamily: "var(--ui-font-family)",
  },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--ui-border)" },
  ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--ui-border)" },
  ".cm-textfield": {
    backgroundColor: "var(--ui-surface)",
    border: "1px solid var(--ui-border-strong)",
    borderRadius: "6px",
    color: "var(--ui-text)",
    padding: "3px 8px",
  },
  ".cm-textfield:focus": { outline: "none", borderColor: "var(--ui-accent)" },
  ".cm-button": {
    backgroundImage: "none",
    backgroundColor: "var(--ui-hover)",
    border: "1px solid var(--ui-border-strong)",
    borderRadius: "6px",
    color: "var(--ui-text)",
    padding: "3px 10px",
  },
  ".cm-button:hover": { borderColor: "var(--ui-accent)" },
  ".cm-findScope": { backgroundColor: "color-mix(in srgb, var(--ui-accent) 7%, transparent)" },
  ".cm-saras-find": {
    display: "flex",
    alignItems: "flex-start",
    gap: "4px",
    padding: "6px 10px 6px 4px",
    fontSize: "12.5px",
  },
  ".cm-saras-find__rows": { display: "flex", flexDirection: "column", gap: "4px", minWidth: 0, flex: 1 },
  ".cm-saras-find__row": { display: "flex", alignItems: "center", gap: "2px" },
  ".cm-saras-find__row[hidden]": { display: "none" },
  ".cm-saras-find .cm-textfield": {
    width: "min(320px, 40vw)",
    marginRight: "4px",
    fontFamily: "var(--editor-font-family)",
    fontSize: "12.5px",
  },
  ".cm-saras-find .cm-textfield.is-invalid": { borderColor: "var(--ui-danger)" },
  ".cm-saras-find button": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minWidth: "24px",
    height: "24px",
    padding: "0 4px",
    border: "1px solid transparent",
    borderRadius: "4px",
    background: "none",
    color: "var(--ui-text-muted)",
    fontFamily: "var(--editor-font-family)",
    fontSize: "12px",
    cursor: "pointer",
  },
  ".cm-saras-find button:hover:not(:disabled)": { backgroundColor: "var(--ui-hover)", color: "var(--ui-text)" },
  ".cm-saras-find button:disabled": { opacity: "0.4", cursor: "default" },
  ".cm-saras-find button[aria-pressed=true]": {
    backgroundColor: "var(--ui-accent-soft)",
    borderColor: "var(--ui-accent)",
    color: "var(--ui-text)",
  },
  ".cm-saras-find__expand svg": { transition: "transform 120ms" },
  ".cm-saras-find__expand.is-open svg": { transform: "rotate(90deg)" },
  ".cm-saras-find__count": {
    minWidth: "72px",
    padding: "0 6px",
    color: "var(--ui-text-muted)",
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  ".cm-saras-find__count.is-empty": { color: "var(--ui-danger)" },
  ".cm-saras-find__error": {
    color: "var(--ui-danger)",
    whiteSpace: "pre-wrap",
    fontSize: "12px",
  },
  ".cm-saras-find__error[hidden]": { display: "none" },
});

export const sarasHighlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword, t.definitionKeyword], color: "var(--syntax-keyword)" },
  { tag: [t.string, t.special(t.string), t.character, t.docString], color: "var(--syntax-string)" },
  { tag: [t.number, t.integer, t.float], color: "var(--syntax-number)" },
  { tag: [t.bool, t.null, t.atom, t.constant(t.name), t.standard(t.name)], color: "var(--syntax-constant)" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "var(--syntax-comment)", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName], color: "var(--syntax-function)" },
  { tag: [t.typeName, t.className, t.namespace, t.definition(t.typeName)], color: "var(--syntax-type)" },
  { tag: [t.variableName, t.definition(t.variableName)], color: "var(--syntax-variable)" },
  { tag: [t.propertyName, t.definition(t.propertyName), t.labelName], color: "var(--syntax-property)" },
  { tag: [t.operator, t.derefOperator, t.arithmeticOperator, t.logicOperator, t.compareOperator], color: "var(--syntax-operator)" },
  { tag: [t.punctuation, t.separator, t.bracket, t.angleBracket, t.squareBracket, t.paren, t.brace], color: "var(--syntax-punctuation)" },
  { tag: [t.tagName], color: "var(--syntax-tag)" },
  { tag: [t.attributeName], color: "var(--syntax-attribute)" },
  { tag: [t.regexp, t.escape], color: "var(--syntax-regexp)" },
  { tag: [t.heading, t.heading1, t.heading2, t.heading3], color: "var(--syntax-heading)", fontWeight: "700" },
  { tag: [t.link, t.url], color: "var(--syntax-link)", textDecoration: "underline" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strong, fontWeight: "700" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: [t.meta, t.annotation, t.self, t.processingInstruction], color: "var(--syntax-keyword)" },
  { tag: t.invalid, color: "var(--syntax-invalid)" },
  { tag: [t.inserted], color: "var(--ui-success)" },
  { tag: [t.deleted], color: "var(--ui-danger)" },
]);

export const sarasSyntax = syntaxHighlighting(sarasHighlightStyle);
