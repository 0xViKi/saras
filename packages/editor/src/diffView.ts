/**
 * Read-only diff views: two editors side by side, or one editor with the
 * removed lines shown inline.
 */
import { goToNextChunk, goToPreviousChunk, MergeView, unifiedMergeView } from "@codemirror/merge";
import type { LanguageSupport } from "@codemirror/language";
import { EditorState, type Extension } from "@codemirror/state";
import { drawSelection, EditorView, highlightSpecialChars, keymap, lineNumbers } from "@codemirror/view";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { sarasEditorTheme, sarasSyntax } from "./theme";

export type DiffLayout = "split" | "inline";

export interface DiffViewArgs {
  parent: HTMLElement;
  original: string;
  modified: string;
  language?: LanguageSupport | null;
  layout: DiffLayout;
  wrap?: boolean;
  /** Collapse unchanged stretches longer than a few lines. */
  collapse?: boolean;
  extensions?: Extension[];
}

export interface DiffViewHandle {
  /** The editor showing the modified text. */
  readonly modified: EditorView;
  readonly original: EditorView | null;
  next(): boolean;
  previous(): boolean;
  destroy(): void;
}

function base(args: DiffViewArgs): Extension {
  return [
    EditorState.readOnly.of(true),
    EditorView.editable.of(false),
    lineNumbers(),
    highlightSpecialChars(),
    drawSelection(),
    highlightSelectionMatches(),
    search(),
    keymap.of(searchKeymap),
    args.wrap ? EditorView.lineWrapping : [],
    args.language ?? [],
    sarasEditorTheme,
    sarasSyntax,
    args.extensions ?? [],
  ];
}

const DIFF = { scanLimit: 2000, timeout: 1500 };

export function createDiffView(args: DiffViewArgs): DiffViewHandle {
  const collapse = args.collapse ? { margin: 3, minSize: 6 } : undefined;
  if (args.layout === "split") {
    const mv = new MergeView({
      a: { doc: args.original, extensions: base(args) },
      b: { doc: args.modified, extensions: base(args) },
      parent: args.parent,
      gutter: true,
      highlightChanges: true,
      collapseUnchanged: collapse,
      diffConfig: DIFF,
    });
    return {
      modified: mv.b,
      original: mv.a,
      next: () => goToNextChunk(mv.b),
      previous: () => goToPreviousChunk(mv.b),
      destroy: () => mv.destroy(),
    };
  }
  const view = new EditorView({
    parent: args.parent,
    state: EditorState.create({
      doc: args.modified,
      extensions: [
        base(args),
        unifiedMergeView({
          original: args.original,
          gutter: true,
          highlightChanges: true,
          mergeControls: false,
          allowInlineDiffs: false,
          syntaxHighlightDeletions: true,
          collapseUnchanged: collapse,
          diffConfig: DIFF,
        }),
      ],
    }),
  });
  return {
    modified: view,
    original: null,
    next: () => goToNextChunk(view),
    previous: () => goToPreviousChunk(view),
    destroy: () => view.destroy(),
  };
}
