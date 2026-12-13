/**
 * The text document tools read from and write back to: the last text
 * editor that was active (a tool tab is itself the active tab while used).
 */
import { create } from "zustand";
import { docTitle, getDoc, isEditable, useDocs } from "../documents";
import { registry } from "../state/docRegistry";
import { toast } from "../state/ui";

export const useToolSource = create<{ docId: string | null }>(() => ({ docId: null }));

let installed = false;

export function installToolSource(): void {
  if (installed) return;
  installed = true;
  const update = () => {
    const { activeId, docs } = useDocs.getState();
    const d = activeId ? docs[activeId] : undefined;
    if (d?.status === "ready" && useToolSource.getState().docId !== d.id) useToolSource.setState({ docId: d.id });
    const cur = useToolSource.getState().docId;
    if (cur && !docs[cur]) useToolSource.setState({ docId: null });
  };
  update();
  useDocs.subscribe(update);
}

export function sourceTitle(): string | null {
  const id = useToolSource.getState().docId;
  const d = id ? getDoc(id) : undefined;
  return d ? docTitle(d) : null;
}

/** The selected text of the source editor, or all of it when nothing is
 *  selected. */
export function sourceText(): { text: string; selection: boolean } | null {
  const id = useToolSource.getState().docId;
  const st = id ? registry.state(id) : null;
  if (!st) return null;
  const sel = st.selection.main;
  if (!sel.empty) return { text: st.sliceDoc(sel.from, sel.to), selection: true };
  return { text: st.doc.toString(), selection: false };
}

/** Replace the source editor's selection (or whole text) with `text`, as
 *  one undoable change. */
export function applyToSource(text: string, label: string): boolean {
  const id = useToolSource.getState().docId;
  const doc = id ? getDoc(id) : undefined;
  const st = id ? registry.state(id) : null;
  if (!id || !doc || !st) {
    toast("info", "No text editor to apply to", "Open or focus a document first.");
    return false;
  }
  if (!isEditable(doc)) {
    toast("warning", `${docTitle(doc)} is read-only`);
    return false;
  }
  const sel = st.selection.main;
  const range = sel.empty ? { from: 0, to: st.doc.length } : { from: sel.from, to: sel.to };
  registry.dispatch(id, { changes: { ...range, insert: text }, selection: { anchor: range.from, head: range.from + text.length }, userEvent: "input.tool" });
  toast("success", `${label} applied to ${docTitle(doc)}`, sel.empty ? "The whole document was replaced. Undo restores it." : "The selection was replaced. Undo restores it.");
  return true;
}

export function copyText(text: string, what = "Copied to clipboard"): void {
  navigator.clipboard.writeText(text).then(
    () => toast("success", what),
    () => toast("danger", "Could not copy to clipboard"),
  );
}
