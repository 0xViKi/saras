import { createEditorState, DEFAULT_EDITOR_OPTIONS, EditorView, languageById, loadLanguage, reconfigure, setLanguage, type EditorOptions } from "@saras/editor";
import type { EditorState, Extension } from "@saras/editor";
import { registry } from "../state/docRegistry";
import { useEditorStatus } from "../state/editorStatus";
import { getSetting } from "../settings/store";
import { getDoc, isEditable, type DocMeta } from "./store";
import { onBufferChanged } from "./changes";

/** Editor options for a document: global settings plus per-document state. */
export function editorOptionsFor(doc: DocMeta | undefined): EditorOptions {
  return {
    ...DEFAULT_EDITOR_OPTIONS,
    tabSize: getSetting("editor.tabSize"),
    insertSpaces: getSetting("editor.insertSpaces"),
    lineNumbers: getSetting("editor.lineNumbers") as EditorOptions["lineNumbers"],
    wordWrap: getSetting("editor.wordWrap"),
    highlightActiveLine: getSetting("editor.highlightActiveLine"),
    bracketMatching: getSetting("editor.bracketMatching"),
    autoCloseBrackets: getSetting("editor.autoCloseBrackets"),
    renderWhitespace: getSetting("editor.renderWhitespace") as EditorOptions["renderWhitespace"],
    foldGutter: getSetting("editor.foldGutter"),
    autocomplete: getSetting("editor.autocomplete"),
    readOnly: doc ? !isEditable(doc) : false,
  };
}

function hostExtensions(id: string): Extension[] {
  return [
    EditorView.updateListener.of((u) => {
      if (u.docChanged) onBufferChanged(id);
      if ((u.selectionSet || u.docChanged) && registry.displayedId() === id) publishCursor(u.state);
    }),
  ];
}

export function publishCursor(state: EditorState): void {
  const sel = state.selection;
  const head = sel.main.head;
  const line = state.doc.lineAt(head);
  let selected = 0;
  for (const r of sel.ranges) selected += r.to - r.from;
  // Column counts tabs as tabSize wide, like other editors.
  const tab = state.tabSize;
  let col = 0;
  for (const ch of line.text.slice(0, head - line.from)) col = ch === "\t" ? col + tab - (col % tab) : col + 1;
  useEditorStatus.setState({ line: line.number, column: col + 1, selected, cursors: sel.ranges.length });
}

/** Create the buffer for a document and start loading its grammar. */
export function createBuffer(id: string, text: string, doc: DocMeta, selection?: { anchor: number; head: number }): void {
  let state = createEditorState({ doc: text, options: editorOptionsFor(doc), extensions: hostExtensions(id) });
  if (selection) {
    const len = state.doc.length;
    state = state.update({
      selection: { anchor: Math.min(selection.anchor, len), head: Math.min(selection.head, len) },
    }).state;
  }
  registry.add(id, state, state.doc);
  void applyLanguage(id, doc.languageId);
}

/** Replace a buffer's whole text (reload from disk), keeping the cursor. */
export function resetBuffer(id: string, text: string, opts: { markSaved: boolean }): void {
  const doc = getDoc(id);
  const old = registry.state(id);
  if (!doc || !old) return;
  const head = Math.min(old.selection.main.head, text.length);
  let state = createEditorState({ doc: text, options: editorOptionsFor(doc), extensions: hostExtensions(id) });
  state = state.update({ selection: { anchor: head } }).state;
  registry.replace(id, state, opts.markSaved ? state.doc : registry.savedText(id));
  void applyLanguage(id, doc.languageId);
}

/** Load a grammar and apply it, unless the document closed or changed
 *  language in the meantime. */
export async function applyLanguage(id: string, languageId: string): Promise<void> {
  const support = await loadLanguage(languageById(languageId));
  const doc = getDoc(id);
  if (!doc || doc.languageId !== languageId || !registry.has(id)) return;
  registry.dispatch(id, { effects: setLanguage(support) });
}

/** Re-apply settings-derived options to a buffer. */
export function refreshBufferOptions(id: string): void {
  if (!registry.has(id)) return;
  registry.dispatch(id, { effects: reconfigure(editorOptionsFor(getDoc(id))) });
}
