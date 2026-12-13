import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentUnit,
  type LanguageSupport,
} from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type Extension, type StateEffect } from "@codemirror/state";
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  highlightTrailingWhitespace,
  highlightWhitespace,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import type { EditorOptions } from "./options";
import { relativeLineNumbers } from "./relativeLineNumbers";
import { sarasEditorTheme, sarasSyntax } from "./theme";

/** One compartment per reconfigurable option group. Shared by all editor
 *  states so that `reconfigure` effects apply to any of them. */
const compartments = {
  language: new Compartment(),
  indentation: new Compartment(),
  lineNumbers: new Compartment(),
  wrap: new Compartment(),
  activeLine: new Compartment(),
  brackets: new Compartment(),
  closeBrackets: new Compartment(),
  whitespace: new Compartment(),
  fold: new Compartment(),
  completion: new Compartment(),
  readOnly: new Compartment(),
} as const;

function indentation(o: EditorOptions): Extension {
  return [
    EditorState.tabSize.of(o.tabSize),
    indentUnit.of(o.insertSpaces ? " ".repeat(o.tabSize) : "\t"),
  ];
}

function optionExtensions(o: EditorOptions) {
  return {
    indentation: indentation(o),
    lineNumbers:
      o.lineNumbers === "off"
        ? []
        : [o.lineNumbers === "relative" ? relativeLineNumbers() : lineNumbers(), highlightActiveLineGutter()],
    wrap: o.wordWrap ? EditorView.lineWrapping : [],
    activeLine: o.highlightActiveLine ? highlightActiveLine() : [],
    brackets: o.bracketMatching ? bracketMatching() : [],
    closeBrackets: o.autoCloseBrackets ? [closeBrackets(), keymap.of(closeBracketsKeymap)] : [],
    whitespace:
      o.renderWhitespace === "all"
        ? [highlightWhitespace(), highlightTrailingWhitespace()]
        : o.renderWhitespace === "trailing"
          ? highlightTrailingWhitespace()
          : [],
    fold: o.foldGutter ? foldGutter({ openText: "⌄", closedText: "›" }) : [],
    completion: o.autocomplete
      ? [autocompletion({ activateOnTypingDelay: 80 }), keymap.of(completionKeymap)]
      : [],
    readOnly: [EditorState.readOnly.of(o.readOnly), EditorView.editable.of(!o.readOnly)],
  };
}

export interface CreateStateArgs {
  doc: string;
  options: EditorOptions;
  language?: LanguageSupport | null;
  /** Extra extensions from the host (update listeners, app keymaps...). */
  extensions?: Extension[];
}

export function createEditorState({ doc, options, language, extensions = [] }: CreateStateArgs): EditorState {
  const opt = optionExtensions(options);
  return EditorState.create({
    doc,
    extensions: [
      // Host extensions come first so their keymaps take precedence.
      extensions,
      compartments.language.of(language ?? []),
      compartments.indentation.of(opt.indentation),
      compartments.lineNumbers.of(opt.lineNumbers),
      compartments.wrap.of(opt.wrap),
      compartments.activeLine.of(opt.activeLine),
      compartments.brackets.of(opt.brackets),
      compartments.closeBrackets.of(opt.closeBrackets),
      compartments.whitespace.of(opt.whitespace),
      compartments.fold.of(opt.fold),
      compartments.completion.of(opt.completion),
      compartments.readOnly.of(opt.readOnly),
      history(),
      drawSelection(),
      dropCursor(),
      highlightSpecialChars(),
      EditorState.allowMultipleSelections.of(true),
      rectangularSelection(),
      crosshairCursor(),
      indentOnInput(),
      highlightSelectionMatches(),
      search({ top: true }),
      keymap.of([...defaultKeymap, ...historyKeymap, ...foldKeymap, ...searchKeymap, indentWithTab]),
      sarasEditorTheme,
      sarasSyntax,
    ],
  });
}

/** Effects that bring a state's options in line with `options`. */
export function reconfigure(options: EditorOptions): StateEffect<unknown>[] {
  const opt = optionExtensions(options);
  return (Object.keys(opt) as (keyof typeof opt)[]).map((k) => compartments[k].reconfigure(opt[k]));
}

export function setLanguage(language: LanguageSupport | null): StateEffect<unknown> {
  return compartments.language.reconfigure(language ?? []);
}
