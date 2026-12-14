/**
 * Read-only diff views: two editors side by side, or one editor with the
 * removed lines shown inline.
 */
import { getChunks, goToNextChunk, goToPreviousChunk, MergeView, unifiedMergeView } from "@codemirror/merge";
import { history, historyKeymap } from "@codemirror/commands";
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

export interface ReviewViewArgs {
  parent: HTMLElement;
  original: string;
  proposed: string;
  language?: LanguageSupport | null;
  wrap?: boolean;
  onChange?: (remainingChunks: number) => void;
}

export interface ReviewViewHandle {
  readonly view: EditorView;
  /** The text as reviewed: proposed changes minus rejected ones, plus any
   *  edits made in the review. */
  text(): string;
  /** Changes not yet accepted or rejected. */
  remaining(): number;
  next(): boolean;
  previous(): boolean;
  destroy(): void;
}

/**
 * An editable inline diff for reviewing proposed changes (AI edits): each
 * change has Accept and Reject buttons. Rejecting restores the original
 * text of that change; accepting keeps it. The reviewed text is the
 * editor's document.
 */
export function createReviewView(args: ReviewViewArgs): ReviewViewHandle {
  const count = (state: EditorState) => getChunks(state)?.chunks.length ?? 0;
  const view = new EditorView({
    parent: args.parent,
    state: EditorState.create({
      doc: args.proposed,
      extensions: [
        lineNumbers(),
        highlightSpecialChars(),
        drawSelection(),
        highlightSelectionMatches(),
        history(),
        keymap.of([...historyKeymap, ...searchKeymap]),
        search(),
        args.wrap ? EditorView.lineWrapping : [],
        args.language ?? [],
        sarasEditorTheme,
        sarasSyntax,
        unifiedMergeView({
          original: args.original,
          gutter: true,
          highlightChanges: true,
          mergeControls: true,
          syntaxHighlightDeletions: true,
          diffConfig: DIFF,
        }),
        EditorView.updateListener.of((u) => {
          if (u.docChanged || u.transactions.some((t) => t.effects.length)) args.onChange?.(count(u.state));
        }),
      ],
    }),
  });
  return {
    view,
    text: () => view.state.doc.toString(),
    remaining: () => count(view.state),
    next: () => goToNextChunk(view),
    previous: () => goToPreviousChunk(view),
    destroy: () => view.destroy(),
  };
}
