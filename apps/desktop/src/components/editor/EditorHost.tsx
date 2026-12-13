import { EditorView, reconfigure } from "@saras/editor";
import { useEffect, useLayoutEffect, useRef } from "react";
import { editorOptionsFor, getDoc, publishCursor, useDocs } from "../../documents";
import { registry } from "../../state/docRegistry";
import { useSettings } from "../../settings/store";

/**
 * Hosts one editor group's CodeMirror view and swaps document instances
 * into it as the group's active tab changes. The view is created once and
 * survives tab switches, so switching costs one `setState`, not an editor
 * rebuild.
 */
export function EditorHost({ groupId, docId, visible }: { groupId: string; docId: string | null; visible: boolean }) {
  const parent = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const settings = useSettings((s) => s.settings);
  const isActiveGroup = useDocs((s) => s.activeGroupId === groupId);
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
      registry.detachView(groupId, v);
      v.destroy();
      view.current = null;
    };
  }, [groupId]);

  useLayoutEffect(() => {
    const v = view.current;
    if (!v) return;
    if (!visible || !docId || !registry.has(docId)) {
      registry.show(groupId, v, null);
      return;
    }
    registry.show(groupId, v, docId);
    v.dispatch({ effects: reconfigure(editorOptionsFor(getDoc(docId))) });
    if (useDocs.getState().activeGroupId !== groupId) return;
    publishCursor(v.state);
    // Keep keyboard focus where the user is (e.g. navigating the explorer).
    const focusElsewhere = document.activeElement?.closest("[data-focus-zone]");
    if (!focusElsewhere) v.focus();
  }, [groupId, docId, visible]);

  // Focus follows the active group when it changes (e.g. Ctrl+2).
  const wasActive = useRef(isActiveGroup);
  const shown = useRef({ docId, visible });
  shown.current = { docId, visible };
  useEffect(() => {
    const became = isActiveGroup && !wasActive.current;
    wasActive.current = isActiveGroup;
    const v = view.current;
    if (!became || !v || !shown.current.docId || !shown.current.visible) return;
    publishCursor(v.state);
    if (!v.hasFocus && !document.activeElement?.closest(".ui-modal, .ui-menu")) v.focus();
  }, [isActiveGroup]);

  useEffect(() => {
    const v = view.current;
    if (v && docId && visible && registry.displayedId(groupId) === docId) {
      v.dispatch({ effects: reconfigure(editorOptionsFor(getDoc(docId))) });
      v.requestMeasure();
    }
  }, [settings, editable, groupId, docId, visible]);

  return <div ref={parent} className="editor-host" hidden={!visible} />;
}
