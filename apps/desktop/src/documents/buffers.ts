import {
  changeMarkers,
  createEditorState,
  DEFAULT_EDITOR_OPTIONS,
  EditorView,
  languageById,
  loadLanguage,
  parseRulers,
  reconfigure,
  setKeyProfile,
  setLanguage,
  type EditorOptions,
} from "@saras/editor";
import { Compartment } from "@saras/editor";
import type { ChangeSet, EditorState, Extension } from "@saras/editor";
import { registry, syncEdit } from "../state/docRegistry";
import { useEditorStatus } from "../state/editorStatus";
import { outlineDocChanged } from "../state/outline";
import { getSetting } from "../settings/store";
import { getDoc, isEditable, useDocs, type DocMeta } from "./store";
import { onBufferChanged } from "./changes";

type LanguageSupport = Awaited<ReturnType<typeof loadLanguage>>;

/** Loaded grammars by language id, so new instances (split views) get
 *  highlighting immediately. */
const loadedLanguages = new Map<string, LanguageSupport>();

/** Editor-level part of the active keyboard profile (e.g. Vim). */
let keyProfile: Extension = [];
/** Gives the text a document's change markers compare with (set by the
 *  Git module, so this module does not depend on it). */
let changeBase: (docId: string) => string | null = () => null;

/** Holds a document's language-server extension (empty when none). */
export const lspCompartment = new Compartment();
let lspExtension: (docId: string) => Extension = () => [];
/** Told about every user edit, before other instances replay it. */
let editHook: ((docId: string, changes: ChangeSet) => void) | null = null;

export function setLspProviders(extension: (docId: string) => Extension, onEdit: (docId: string, changes: ChangeSet) => void): void {
  lspExtension = extension;
  editHook = onEdit;
}

/** Re-read a document's language-server extension into all its instances. */
export function refreshLspExtension(docId: string): void {
  if (registry.has(docId)) registry.broadcast(docId, [lspCompartment.reconfigure(lspExtension(docId))]);
}

export function setChangeBaseProvider(provider: (docId: string) => string | null): void {
  changeBase = provider;
}

/** Extensions every buffer gets from the host (e.g. editor keymaps). */
let hostKeymap: Extension = [];

/** Editor options for a document: settings plus per-document state. */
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
    autoIndent: getSetting("editor.autoIndent"),
    indentGuides: getSetting("editor.indentGuides"),
    activeIndentGuide: getSetting("editor.activeIndentGuide"),
    rulers: parseRulers(getSetting("editor.rulers")),
    minimap: getSetting("editor.minimap"),
    cursorStyle: getSetting("editor.cursorStyle") as EditorOptions["cursorStyle"],
    cursorBlinking: getSetting("editor.cursorBlinking"),
    autocomplete: getSetting("editor.autocomplete"),
    suggestOnType: getSetting("editor.suggestOnType"),
    suggestDelay: getSetting("editor.suggestDelay"),
    acceptSuggestionOnEnter: getSetting("editor.acceptSuggestionOnEnter"),
    wordBasedSuggestions: getSetting("editor.wordBasedSuggestions"),
    snippetSuggestions: getSetting("editor.snippetSuggestions"),
    readOnly: doc ? !isEditable(doc) : false,
  };
}

/** Extensions other modules add to every editor (e.g. user snippets). */
const extraExtensions: ((id: string) => Extension)[] = [];

export function addHostExtension(f: (id: string) => Extension): void {
  extraExtensions.push(f);
}

function hostExtensions(id: string, groupId: string): Extension[] {
  return [
    hostKeymap,
    ...extraExtensions.map((f) => f(id)),
    changeMarkers(() => changeBase(id)),
    lspCompartment.of(lspExtension(id)),
    EditorView.updateListener.of((u) => {
      let edited = false;
      for (const tr of u.transactions) {
        if (tr.docChanged && !tr.annotation(syncEdit)) {
          edited = true;
          editHook?.(id, tr.changes);
          registry.propagate(id, groupId, tr.changes);
        }
      }
      if (edited) {
        onBufferChanged(id);
        outlineDocChanged(id);
      }
      if ((u.selectionSet || u.docChanged || u.focusChanged) && registry.isFocusedInstance(id, groupId)) publishCursor(u.state);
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
  useEditorStatus.setState({ line: line.number, column: col + 1, selected, cursors: sel.ranges.length, head });
}

function clampSelection(state: EditorState, selection: { anchor: number; head: number } | undefined): EditorState {
  if (!selection) return state;
  const len = state.doc.length;
  return state.update({ selection: { anchor: Math.min(selection.anchor, len), head: Math.min(selection.head, len) } }).state;
}

function makeState(id: string, groupId: string, text: string, selection?: { anchor: number; head: number }): EditorState {
  const doc = getDoc(id);
  const languageId = doc?.languageId;
  const state = createEditorState({
    doc: text,
    options: editorOptionsFor(doc),
    language: languageId ? loadedLanguages.get(languageId) : null,
    languageId,
    keyProfile,
    extensions: hostExtensions(id, groupId),
  });
  return clampSelection(state, selection);
}

registry.setFactory((id, groupId, text, from) => {
  const main = from?.selection.main;
  return makeState(id, groupId, text, main ? { anchor: main.anchor, head: main.head } : undefined);
});

/** Create the buffer for a document, with its first instance in
 *  `groupId`, and start loading its grammar. */
export function createBuffer(
  id: string,
  groupId: string,
  text: string,
  doc: DocMeta,
  selection?: { anchor: number; head: number },
): void {
  // The factory reads metadata from the store, which may not hold `doc`
  // yet; build the first state directly.
  const state = clampSelection(
    createEditorState({
      doc: text,
      options: editorOptionsFor(doc),
      language: loadedLanguages.get(doc.languageId),
      languageId: doc.languageId,
      keyProfile,
      extensions: hostExtensions(id, groupId),
    }),
    selection,
  );
  registry.add(id, groupId, state, state.doc);
  void applyLanguage(id, doc.languageId);
}

/** Replace a buffer's whole text (reload from disk), keeping cursors. */
export function resetBuffer(id: string, text: string, opts: { markSaved: boolean }): void {
  const doc = getDoc(id);
  if (!doc || !registry.has(id)) return;
  const saved = registry.savedText(id);
  registry.reset(id, text, (state) => (opts.markSaved || !saved ? state.doc : saved));
  void applyLanguage(id, doc.languageId);
}

/** Load a grammar and apply it, unless the document closed or changed
 *  language in the meantime. */
export async function applyLanguage(id: string, languageId: string): Promise<void> {
  const support = await loadLanguage(languageById(languageId));
  loadedLanguages.set(languageId, support);
  const doc = getDoc(id);
  if (!doc || doc.languageId !== languageId || !registry.has(id)) return;
  registry.broadcast(id, [setLanguage(support, languageId)]);
  outlineDocChanged(id);
}

/** Re-apply settings-derived options to a buffer. */
export function refreshBufferOptions(id: string): void {
  if (!registry.has(id)) return;
  registry.broadcast(id, reconfigure(editorOptionsFor(getDoc(id))));
}

/** Install the editor part of a keyboard profile in every buffer. */
export function setBufferKeyProfile(profile: Extension, ids: string[]): void {
  keyProfile = profile;
  for (const id of ids) registry.broadcast(id, [setKeyProfile(profile)]);
}

/** Set host keymaps for buffers created from now on. */
export function setHostKeymap(ext: Extension): void {
  hostKeymap = ext;
}

// The registry routes reads and edits to the focused group's instance.
registry.setFocusedGroup(useDocs.getState().activeGroupId);
useDocs.subscribe((s, prev) => {
  if (s.activeGroupId !== prev.activeGroupId) registry.setFocusedGroup(s.activeGroupId);
});
