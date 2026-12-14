import { EditorSelection } from "@saras/editor";
import { activateDoc, groupsOf } from "../documents";
import { registry } from "../state/docRegistry";

/** Show a document's editor with the cursor on a 1-based line. */
export function revealLine(docId: string, line: number): void {
  const groupId = groupsOf(docId)[0];
  if (!groupId) return;
  activateDoc(docId, groupId);
  // The view attaches to the group on the next frame.
  requestAnimationFrame(() => {
    const view = registry.viewOf(groupId);
    if (!view || registry.displayedId(groupId) !== docId) return;
    const n = Math.min(Math.max(1, line), view.state.doc.lines);
    view.dispatch({ selection: EditorSelection.cursor(view.state.doc.line(n).from), scrollIntoView: true });
    view.focus();
  });
}
