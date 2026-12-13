import {
  acceptCompletion,
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completeAnyWord,
  completionKeymap,
} from "@codemirror/autocomplete";
import { history, historyKeymap, indentWithTab, insertNewline, simplifySelection, standardKeymap } from "@codemirror/commands";
import {
  bracketMatching,
  foldGutter,
  indentOnInput,
  indentUnit,
  type LanguageSupport,
} from "@codemirror/language";
import { highlightSelectionMatches } from "@codemirror/search";
import { closeFind, findAndReplace } from "./find";
import { Compartment, EditorState, Prec, type Extension, type StateEffect } from "@codemirror/state";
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
import { indentationMarkers } from "@replit/codemirror-indentation-markers";
import { showMinimap } from "@replit/codemirror-minimap";
import type { EditorOptions } from "./options";
import { relativeLineNumbers } from "./relativeLineNumbers";
import { bookmarks } from "./bookmarks";
import { cursorStyle, rulers } from "./rulers";
import { snippetExtension, snippetsEnabled } from "./snippets";
import { sarasEditorTheme, sarasSyntax } from "./theme";

/** One compartment per reconfigurable option group. Shared by all editor
 *  states so that `reconfigure` effects apply to any of them. */
const compartments = {
  language: new Compartment(),
  keyProfile: new Compartment(),
  indentation: new Compartment(),
  autoIndent: new Compartment(),
  lineNumbers: new Compartment(),
  wrap: new Compartment(),
  activeLine: new Compartment(),
  brackets: new Compartment(),
  closeBrackets: new Compartment(),
  whitespace: new Compartment(),
  fold: new Compartment(),
  guides: new Compartment(),
  rulers: new Compartment(),
  minimap: new Compartment(),
  cursor: new Compartment(),
  completion: new Compartment(),
  readOnly: new Compartment(),
} as const;

type OptionGroup = Exclude<keyof typeof compartments, "language" | "keyProfile">;

function indentation(o: EditorOptions): Extension {
  return [
    EditorState.tabSize.of(o.tabSize),
    indentUnit.of(o.insertSpaces ? " ".repeat(o.tabSize) : "\t"),
  ];
}

function completion(o: EditorOptions): Extension {
  if (!o.autocomplete) return snippetsEnabled.of(false);
  const keys = completionKeymap.filter((k) => o.acceptSuggestionOnEnter || k.key !== "Enter");
  return [
    autocompletion({
      activateOnTyping: o.suggestOnType,
      activateOnTypingDelay: o.suggestDelay,
      defaultKeymap: false,
      icons: true,
    }),
    Prec.highest(keymap.of([...keys, { key: "Tab", run: acceptCompletion }])),
    o.wordBasedSuggestions ? EditorState.languageData.of(() => [{ autocomplete: completeAnyWord }]) : [],
    snippetsEnabled.of(o.snippetSuggestions),
  ];
}

function minimap(enabled: boolean): Extension {
  if (!enabled) return [];
  return showMinimap.of({
    create: () => {
      const dom = document.createElement("div");
      dom.className = "cm-saras-minimap";
      return { dom };
    },
    displayText: "blocks",
    showOverlay: "mouse-over",
  });
}

function optionExtensions(o: EditorOptions): Record<OptionGroup, Extension> {
  return {
    indentation: indentation(o),
    autoIndent: o.autoIndent ? indentOnInput() : Prec.high(keymap.of([{ key: "Enter", run: insertNewline }])),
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
    guides: o.indentGuides
      ? indentationMarkers({
          highlightActiveBlock: o.activeIndentGuide,
          hideFirstIndent: false,
          markerType: "fullScope",
          thickness: 1,
          colors: {
            light: "var(--editor-indent-guide)",
            dark: "var(--editor-indent-guide)",
            activeLight: "var(--editor-gutter-text)",
            activeDark: "var(--editor-gutter-text)",
          },
        })
      : [],
    rulers: rulers(o.rulers),
    minimap: minimap(o.minimap),
    cursor: [drawSelection({ cursorBlinkRate: o.cursorBlinking ? 1200 : 0 }), cursorStyle(o.cursorStyle)],
    completion: completion(o),
    readOnly: [EditorState.readOnly.of(o.readOnly), EditorView.editable.of(!o.readOnly)],
  };
}

export interface CreateStateArgs {
  doc: string;
  options: EditorOptions;
  language?: LanguageSupport | null;
  languageId?: string;
  /** Keymap profile extension (Vim, Emacs), placed before all other keymaps. */
  keyProfile?: Extension;
  /** Extra extensions from the host (update listeners, app keymaps...). */
  extensions?: Extension[];
}

function languageExtension(language: LanguageSupport | null | undefined, languageId: string | undefined): Extension {
  return [language ?? [], languageId ? snippetExtension(languageId) : []];
}

export function createEditorState({
  doc,
  options,
  language,
  languageId,
  keyProfile = [],
  extensions = [],
}: CreateStateArgs): EditorState {
  const opt = optionExtensions(options);
  return EditorState.create({
    doc,
    extensions: [
      // The key profile (e.g. Vim) must see keys before anything else.
      compartments.keyProfile.of(keyProfile),
      // Host extensions come next so their keymaps take precedence.
      extensions,
      compartments.language.of(languageExtension(language, languageId)),
      (Object.keys(opt) as OptionGroup[]).map((k) => compartments[k].of(opt[k])),
      history(),
      bookmarks(),
      dropCursor(),
      highlightSpecialChars(),
      EditorState.allowMultipleSelections.of(true),
      rectangularSelection(),
      crosshairCursor(),
      highlightSelectionMatches(),
      findAndReplace(),
      // Named editing commands (line moves, comments, folding, multi-cursor,
      // find...) are bound by the application; see commands.ts.
      keymap.of([
        ...standardKeymap,
        ...historyKeymap,
        { key: "Escape", run: closeFind },
        { key: "Escape", run: simplifySelection },
        indentWithTab,
      ]),
      sarasEditorTheme,
      sarasSyntax,
    ],
  });
}

/** Effects that bring a state's options in line with `options`. */
export function reconfigure(options: EditorOptions): StateEffect<unknown>[] {
  const opt = optionExtensions(options);
  return (Object.keys(opt) as OptionGroup[]).map((k) => compartments[k].reconfigure(opt[k]));
}

export function setLanguage(language: LanguageSupport | null, languageId?: string): StateEffect<unknown> {
  return compartments.language.reconfigure(languageExtension(language, languageId));
}

export function setKeyProfile(profile: Extension): StateEffect<unknown> {
  return compartments.keyProfile.reconfigure(profile);
}
