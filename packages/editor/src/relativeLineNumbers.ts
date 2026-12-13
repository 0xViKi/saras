import { gutter, GutterMarker, type EditorView } from "@codemirror/view";

class NumberMarker extends GutterMarker {
  constructor(private readonly text: string) {
    super();
  }
  override eq(other: NumberMarker): boolean {
    return other.text === this.text;
  }
  override toDOM(): Node {
    return document.createTextNode(this.text);
  }
}

/** Line-number gutter showing the distance from the cursor line (Vim style),
 *  with the absolute number on the cursor line itself. */
export function relativeLineNumbers() {
  return gutter({
    class: "cm-lineNumbers",
    lineMarker(view: EditorView, line) {
      const doc = view.state.doc;
      const n = doc.lineAt(line.from).number;
      const cur = doc.lineAt(view.state.selection.main.head).number;
      return new NumberMarker(n === cur ? String(n) : String(Math.abs(n - cur)));
    },
    lineMarkerChange: (update) => update.selectionSet,
    initialSpacer: (view) => new NumberMarker(String(view.state.doc.lines)),
    updateSpacer: (_spacer, update) => new NumberMarker(String(update.view.state.doc.lines)),
  });
}
