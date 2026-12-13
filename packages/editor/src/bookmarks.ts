import { RangeSet, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { EditorView, gutter, GutterMarker } from "@codemirror/view";

class BookmarkMarker extends GutterMarker {
  override elementClass = "cm-bookmarked";
  override toDOM() {
    const el = document.createElement("span");
    el.className = "cm-bookmark";
    el.setAttribute("aria-label", "Bookmark");
    return el;
  }
}
const marker = new BookmarkMarker();

/** Toggle the bookmark on the line starting at a position. */
export const toggleBookmarkEffect = StateEffect.define<number>({ map: (pos, mapping) => mapping.mapPos(pos) });
/** Replace all bookmarks with bookmarks on these line numbers. */
export const setBookmarksEffect = StateEffect.define<number[]>();

export const bookmarkField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(set, tr) {
    let next = set.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(toggleBookmarkEffect)) {
        const line = tr.state.doc.lineAt(Math.min(e.value, tr.state.doc.length));
        let exists = false;
        next.between(line.from, line.from, () => {
          exists = true;
        });
        next = exists
          ? next.update({ filter: (from) => from !== line.from, filterFrom: line.from, filterTo: line.from })
          : next.update({ add: [marker.range(line.from)] });
      } else if (e.is(setBookmarksEffect)) {
        const doc = tr.state.doc;
        const lines = [...new Set(e.value.filter((n) => n >= 1 && n <= doc.lines))].sort((a, b) => a - b);
        next = RangeSet.of(lines.map((n) => marker.range(doc.line(n).from)));
      }
    }
    return next;
  },
});

/** Line numbers that carry a bookmark, in order. */
export function bookmarkLines(state: EditorState): number[] {
  const out: number[] = [];
  const set = state.field(bookmarkField, false);
  if (!set) return out;
  const iter = set.iter();
  for (; iter.value; iter.next()) {
    const n = state.doc.lineAt(iter.from).number;
    if (out[out.length - 1] !== n) out.push(n);
  }
  return out;
}

/** The position of the next (or previous) bookmark, wrapping around. */
export function adjacentBookmark(state: EditorState, dir: 1 | -1): number | null {
  const lines = bookmarkLines(state);
  if (!lines.length) return null;
  const current = state.doc.lineAt(state.selection.main.head).number;
  const target =
    dir === 1 ? (lines.find((n) => n > current) ?? lines[0]!) : ([...lines].reverse().find((n) => n < current) ?? lines[lines.length - 1]!);
  return state.doc.line(target).from;
}

export function bookmarks(): Extension {
  return [
    bookmarkField,
    gutter({
      class: "cm-bookmark-gutter",
      markers: (view) => view.state.field(bookmarkField),
      initialSpacer: () => marker,
    }),
    EditorView.theme({
      ".cm-bookmark-gutter": { width: "10px" },
      ".cm-bookmark": {
        display: "inline-block",
        width: "6px",
        height: "6px",
        borderRadius: "50%",
        backgroundColor: "var(--ui-accent)",
      },
      ".cm-bookmark-gutter .cm-gutterElement": { display: "flex", alignItems: "center", justifyContent: "center" },
    }),
  ];
}
