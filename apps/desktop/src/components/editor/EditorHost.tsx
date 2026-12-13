import { EditorView, reconfigure } from "@saras/editor";
import { useEffect, useLayoutEffect, useRef } from "react";
import { editorOptionsFor, getDoc, publishCursor, useDocs } from "../../documents";
import { registry } from "../../state/docRegistry";
import { useSettings } from "../../settings/store";

/**
 * Hosts the single CodeMirror view and swaps document buffers into it as
 * the active tab changes. The view is created once and survives tab
 * switches, so switching costs one `setState`, not an editor rebuild.
 */
export function EditorHost({ docId, visible }: { docId: string | null; visible: boolean }) {
  const parent = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const settings = useSettings((s) => s.settings);
  const editable = useDocs((s) => {
    const d = docId ? s.docs[docId] : undefined;
    return d ? `${d.allowEdit}|${d.lossy}|${d.diskReadOnly}` : "";
  });

  // A layout effect, declared first, so the view exists before the effect
  // below shows a document in it on the very first render.
  useLayoutEffect(() => {
    const v = new EditorView({ parent: parent.current! });
    view.current = v;
    return () => {
      registry.detachView(v);
      v.destroy();
      view.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const v = view.current;
    if (!v) return;
    if (!visible || !docId || !registry.has(docId)) {
      registry.show(v, null);
      return;
    }
    registry.show(v, docId);
    v.dispatch({ effects: reconfigure(editorOptionsFor(getDoc(docId))) });
    publishCursor(v.state);
    // Keep keyboard focus where the user is (e.g. navigating the explorer).
    const focusInSidebar = document.activeElement?.closest("[data-focus-zone]");
    if (!focusInSidebar) v.focus();
  }, [docId, visible]);

  useEffect(() => {
    const v = view.current;
    if (v && docId && visible && registry.displayedId() === docId) {
      v.dispatch({ effects: reconfigure(editorOptionsFor(getDoc(docId))) });
      v.requestMeasure();
    }
  }, [settings, editable, docId, visible]);

  return <div ref={parent} className="editor-host" hidden={!visible} />;
}
