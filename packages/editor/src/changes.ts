/**
 * Change markers: compare the document with a base text (for example the
 * staged version of the file) and mark added, modified and deleted lines in
 * a gutter. Also: jump to the next/previous change and revert a change.
 *
 * The comparison is incremental: edits update the chunk list with
 * `Chunk.updateB` instead of diffing the whole document again.
 */
import { Chunk } from "@codemirror/merge";
import { RangeSet, StateEffect, StateField, Text, type EditorState, type Extension } from "@codemirror/state";
import { EditorView, gutter, GutterMarker } from "@codemirror/view";

export type LineChangeKind = "added" | "modified" | "deleted";

/** A change in line terms (1-based line numbers, counts may be 0). */
export interface LineChange {
  kind: LineChangeKind;
  /** First line in the document (for a deletion: the line after it). */
  line: number;
  lines: number;
  baseLine: number;
  baseLines: number;
}

const DIFF_CONFIG = { scanLimit: 500, timeout: 200 };

interface ChangeState {
  base: Text | null;
  chunks: readonly Chunk[];
}

/** Set (or with null, clear) the text the document is compared with. */
export const setChangeBase = StateEffect.define<string | null>();

export const changeField = StateField.define<ChangeState>({
  create: () => ({ base: null, chunks: [] }),
  update(value, tr) {
    let next = value;
    for (const e of tr.effects) {
      if (e.is(setChangeBase)) {
        const base = e.value === null ? null : Text.of(e.value.split("\n"));
        next = { base, chunks: base ? Chunk.build(base, tr.state.doc, DIFF_CONFIG) : [] };
        return next;
      }
    }
    if (tr.docChanged && next.base) {
      next = { base: next.base, chunks: Chunk.updateB(next.chunks, next.base, tr.state.doc, tr.changes, DIFF_CONFIG) };
    }
    return next;
  },
});

function span(doc: Text, from: number, to: number): { line: number; count: number } {
  if (from >= to) {
    const line = from > doc.length ? doc.lines + 1 : doc.lineAt(from).number;
    return { line, count: 0 };
  }
  const first = doc.lineAt(Math.min(from, doc.length)).number;
  const last = doc.lineAt(Math.min(to - 1, doc.length)).number;
  return { line: first, count: last - first + 1 };
}

/** The changes between the base and the document, in line terms. */
export function lineChanges(state: EditorState): LineChange[] {
  const { base, chunks } = state.field(changeField, false) ?? { base: null, chunks: [] };
  if (!base) return [];
  return chunks.map((c) => {
    const a = span(base, c.fromA, c.toA);
    const b = span(state.doc, c.fromB, c.toB);
    const kind: LineChangeKind = b.count === 0 ? "deleted" : a.count === 0 ? "added" : "modified";
    return { kind, line: b.line, lines: b.count, baseLine: a.line, baseLines: a.count };
  });
}

/** Line changes between two texts (for tests and summaries). */
export function diffLines(base: string, doc: string): LineChange[] {
  const a = Text.of(base.split("\n"));
  const b = Text.of(doc.split("\n"));
  return Chunk.build(a, b, DIFF_CONFIG).map((c) => {
    const sa = span(a, c.fromA, c.toA);
    const sb = span(b, c.fromB, c.toB);
    const kind: LineChangeKind = sb.count === 0 ? "deleted" : sa.count === 0 ? "added" : "modified";
    return { kind, line: sb.line, lines: sb.count, baseLine: sa.line, baseLines: sa.count };
  });
}

class ChangeMarker extends GutterMarker {
  constructor(readonly kind: LineChangeKind) {
    super();
  }
  override eq(other: ChangeMarker): boolean {
    return other.kind === this.kind;
  }
  override toDOM(): Node {
    const el = document.createElement("div");
    el.className = `cm-change-marker cm-change-marker--${this.kind}`;
    el.title = this.kind === "added" ? "Added lines" : this.kind === "modified" ? "Changed lines" : "Deleted lines";
    return el;
  }
}

const MARKERS: Record<LineChangeKind, ChangeMarker> = {
  added: new ChangeMarker("added"),
  modified: new ChangeMarker("modified"),
  deleted: new ChangeMarker("deleted"),
};

function markers(state: EditorState): RangeSet<GutterMarker> {
  const ranges = [];
  const doc = state.doc;
  for (const c of lineChanges(state)) {
    if (c.kind === "deleted") {
      // Shown on the line above the deletion (or the first line).
      const at = Math.max(1, Math.min(doc.lines, c.line - 1));
      ranges.push(MARKERS.deleted.range(doc.line(at).from));
    } else {
      for (let n = c.line; n < c.line + c.lines && n <= doc.lines; n++) ranges.push(MARKERS[c.kind].range(doc.line(n).from));
    }
  }
  return RangeSet.of(ranges, true);
}

const changeGutterTheme = EditorView.baseTheme({
  ".cm-change-gutter": { width: "4px", marginRight: "2px" },
  ".cm-change-gutter .cm-gutterElement": { padding: "0" },
  ".cm-change-marker": { height: "100%", width: "3px" },
  ".cm-change-marker--added": { background: "var(--editor-change-added, #3fb950)" },
  ".cm-change-marker--modified": { background: "var(--editor-change-modified, #4493f8)" },
  ".cm-change-marker--deleted": {
    width: "0",
    height: "0",
    marginTop: "calc(100% - 4px)",
    borderLeft: "5px solid var(--editor-change-deleted, #f85149)",
    borderTop: "4px solid transparent",
    borderBottom: "4px solid transparent",
  },
});

/** The change field and its gutter. Add once; set the base with
 *  `setChangeBase`. `initialBase` gives the base for new states (for
 *  example a second view of the same document). */
export function changeMarkers(initialBase?: () => string | null): Extension {
  return [
    initialBase
      ? changeField.init((state) => {
          const text = initialBase();
          const base = text === null ? null : Text.of(text.split("\n"));
          return { base, chunks: base ? Chunk.build(base, state.doc, DIFF_CONFIG) : [] };
        })
      : changeField,
    gutter({
      class: "cm-change-gutter",
      markers: (view) => markers(view.state),
      initialSpacer: () => MARKERS.added,
    }),
    changeGutterTheme,
  ];
}

/** Move the cursor to the next (or previous) change. */
export function gotoChange(view: EditorView, dir: 1 | -1): boolean {
  const changes = lineChanges(view.state);
  if (changes.length === 0) return false;
  const doc = view.state.doc;
  const here = doc.lineAt(view.state.selection.main.head).number;
  const starts = changes.map((c) => Math.max(1, Math.min(doc.lines, c.line)));
  let target = dir > 0 ? starts.find((l) => l > here) : [...starts].reverse().find((l) => l < here);
  target ??= dir > 0 ? starts[0] : starts[starts.length - 1];
  const pos = doc.line(target!).from;
  view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
  return true;
}

/** The change touching the cursor line, if any. */
export function changeAtCursor(state: EditorState): LineChange | undefined {
  const line = state.doc.lineAt(state.selection.main.head).number;
  return lineChanges(state).find((c) =>
    c.kind === "deleted" ? line === c.line - 1 || line === c.line || (c.line > state.doc.lines && line === state.doc.lines) : line >= c.line && line < c.line + c.lines,
  );
}

/** Put the base version of the change at the cursor back. */
export function revertChange(view: EditorView): boolean {
  const state = view.state;
  const base = state.field(changeField, false)?.base;
  const change = changeAtCursor(state);
  if (!base || !change) return false;
  const doc = state.doc;
  const baseText = change.baseLines
    ? base.sliceString(base.line(change.baseLine).from, base.line(change.baseLine + change.baseLines - 1).to)
    : "";
  let from: number;
  let to: number;
  let insert: string;
  if (change.lines > 0 && change.baseLines > 0) {
    from = doc.line(change.line).from;
    to = doc.line(change.line + change.lines - 1).to;
    insert = baseText;
  } else if (change.lines > 0) {
    // Added lines: remove them with one adjoining line break.
    const last = change.line + change.lines - 1;
    if (last < doc.lines) {
      from = doc.line(change.line).from;
      to = doc.line(last + 1).from;
    } else if (change.line > 1) {
      from = doc.line(change.line - 1).to;
      to = doc.length;
    } else {
      from = 0;
      to = doc.length;
    }
    insert = "";
  } else {
    // Deleted lines: insert them before the line that followed them.
    if (change.line <= doc.lines) {
      from = to = doc.line(change.line).from;
      insert = baseText + "\n";
    } else {
      from = to = doc.length;
      insert = "\n" + baseText;
    }
  }
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: from }, userEvent: "revert" });
  return true;
}
