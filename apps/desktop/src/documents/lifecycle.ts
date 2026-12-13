/**
 * Opening, closing and reloading documents, and tab-order operations.
 */
import { detectLanguage, PLAIN_TEXT_ID } from "@saras/editor";
import type { LineEnding, TextDocument, TextEncoding } from "@saras/shared-types";
import { ipc } from "../ipc/client";
import { AppError } from "../ipc/errors";
import { basename, rebase } from "../lib/paths";
import { platform } from "../lib/platform";
import { newId } from "../lib/timing";
import { registry } from "../state/docRegistry";
import { ask, reportError, toast } from "../state/ui";
import { getSetting } from "../settings/store";
import { applyLanguage, createBuffer, refreshBufferOptions, resetBuffer } from "./buffers";
import { dropDocTimers, persistRecovery, recomputeDirty } from "./changes";
import { saveDoc } from "./save";
import { docTitle, findDocByPath, getDoc, updateDoc, useDocs, type DocMeta } from "./store";

const MAX_CLOSED = 30;

export function languageForPath(path: string): string {
  return detectLanguage(basename(path))?.name ?? PLAIN_TEXT_ID;
}

function defaultLineEnding(): LineEnding {
  const pref = getSetting("files.defaultLineEnding");
  if (pref === "lf" || pref === "crlf") return pref;
  return platform() === "windows" ? "crlf" : "lf";
}

function baseMeta(id: string, path: string | null): DocMeta {
  const lineEnding = defaultLineEnding();
  return {
    id,
    path,
    untitledIndex: null,
    languageId: path ? languageForPath(path) : PLAIN_TEXT_ID,
    encoding: "utf8",
    hasBom: false,
    lineEnding,
    mixedLineEndings: false,
    lossy: false,
    diskReadOnly: false,
    allowEdit: false,
    stamp: null,
    savedFormat: { encoding: "utf8", hasBom: false, lineEnding },
    dirty: false,
    pinned: false,
    status: "loading",
    error: null,
    conflict: null,
    saving: false,
  };
}

function metaFromFile(meta: DocMeta, file: TextDocument): DocMeta {
  return {
    ...meta,
    encoding: file.encoding,
    hasBom: file.hasBom,
    lineEnding: file.lineEnding,
    mixedLineEndings: file.mixedLineEndings,
    lossy: file.lossy,
    diskReadOnly: file.readOnly,
    stamp: file.stamp,
    savedFormat: { encoding: file.encoding, hasBom: file.hasBom, lineEnding: file.lineEnding },
    status: "ready",
    error: null,
    conflict: null,
  };
}

/** Insert a new tab after the active one and optionally activate it. */
function insertDoc(meta: DocMeta, activate: boolean): void {
  useDocs.setState((s) => {
    const order = [...s.order];
    const at = s.activeId ? order.indexOf(s.activeId) + 1 : order.length;
    order.splice(at, 0, meta.id);
    return { docs: { ...s.docs, [meta.id]: meta }, order, activeId: activate ? meta.id : s.activeId };
  });
}

export interface OpenOptions {
  activate?: boolean;
  /** Restore a previous session's document id, selection and scroll. */
  restore?: { id: string; selection?: { anchor: number; head: number }; scrollTop?: number; pinned?: boolean; languageId?: string };
  /** Unsaved text recovered after a crash, applied over the disk content. */
  recovered?: string;
}

/** Open a file in a tab, or focus it if it is already open. */
export async function openFile(path: string, opts: OpenOptions = {}): Promise<string | null> {
  const activate = opts.activate ?? true;
  const existing = findDocByPath(path);
  if (existing) {
    if (activate) activateDoc(existing.id);
    return existing.id;
  }
  const id = opts.restore?.id ?? newId();
  const meta = baseMeta(id, path);
  if (opts.restore?.languageId) meta.languageId = opts.restore.languageId;
  meta.pinned = opts.restore?.pinned ?? false;
  insertDoc(meta, activate);

  try {
    const file = await ipc.readTextFile(path);
    if (!getDoc(id)) return null; // closed while loading
    const ready = metaFromFile(getDoc(id)!, file);
    // Create the buffer before publishing "ready", so renderers never see a
    // ready document without text.
    createBuffer(id, file.content, ready, opts.restore?.selection);
    useDocs.setState((s) => ({ docs: { ...s.docs, [id]: ready } }));
    if (opts.restore?.scrollTop) registry.setScroll(id, opts.restore.scrollTop);
    if (opts.recovered !== undefined && opts.recovered !== file.content) {
      registry.dispatch(id, { changes: { from: 0, to: registry.state(id)!.doc.length, insert: opts.recovered } });
      recomputeDirty(id);
    }
    return id;
  } catch (err) {
    const e = AppError.from(err);
    if (opts.recovered !== undefined && e.kind === "notFound") {
      // The file is gone but we hold unsaved content for it: keep it.
      const meta2: DocMeta = { ...getDoc(id)!, status: "ready", conflict: "deleted" };
      createBuffer(id, "", meta2);
      useDocs.setState((s) => ({ docs: { ...s.docs, [id]: meta2 } }));
      registry.dispatch(id, { changes: { from: 0, insert: opts.recovered } });
      registry.setSavedText(id, registry.state(id)!.doc.slice(0, 0));
      updateDoc(id, { dirty: true });
      return id;
    }
    updateDoc(id, { status: "error", error: { kind: e.kind, message: e.message } });
    return id;
  }
}

function nextUntitledIndex(): number {
  const used = new Set(Object.values(useDocs.getState().docs).map((d) => d.untitledIndex));
  let n = 1;
  while (used.has(n)) n++;
  return n;
}

/** Create an empty untitled document. */
export function newUntitled(opts: { content?: string; id?: string; untitledIndex?: number; languageId?: string } = {}): string {
  const id = opts.id ?? newId();
  const meta: DocMeta = {
    ...baseMeta(id, null),
    untitledIndex: opts.untitledIndex ?? nextUntitledIndex(),
    languageId: opts.languageId ?? PLAIN_TEXT_ID,
    status: "ready",
  };
  insertDoc(meta, true);
  createBuffer(id, "", meta);
  if (opts.content) {
    registry.dispatch(id, { changes: { from: 0, insert: opts.content } });
    updateDoc(id, { dirty: true });
  }
  return id;
}

export function activateDoc(id: string): void {
  const s = useDocs.getState();
  if (!s.docs[id] || s.activeId === id) return;
  const prev = s.activeId;
  useDocs.setState({ activeId: id });
  if (prev && getSetting("files.autoSave") === "onFocusChange") {
    const p = getDoc(prev);
    if (p?.dirty && p.path && !p.conflict) void saveDoc(prev, { quiet: true });
  }
}

/** Close a tab, asking to save if it has unsaved changes. Returns false if
 *  the user cancelled. */
export async function closeDoc(id: string, opts: { force?: boolean } = {}): Promise<boolean> {
  const doc = getDoc(id);
  if (!doc) return true;
  if (doc.dirty && !opts.force) {
    activateDoc(id);
    const choice = await ask({
      title: "Unsaved changes",
      message: `Do you want to save the changes you made to ${docTitle(doc)}?`,
      detail: "Your changes will be lost if you don't save them.",
      buttons: [
        { value: "save", label: "Save", variant: "primary" },
        { value: "discard", label: "Don't Save", variant: "danger" },
        { value: "cancel", label: "Cancel", variant: "ghost" },
      ],
      cancelValue: "cancel",
    });
    if (choice === "cancel") return false;
    if (choice === "save" && !(await saveDoc(id))) return false;
  }
  removeDoc(id);
  return true;
}

/** Remove a document without prompting. */
function removeDoc(id: string): void {
  const doc = getDoc(id);
  dropDocTimers(id);
  registry.remove(id);
  void ipc.deleteRecovery(id).catch(() => {});
  useDocs.setState((s) => {
    const order = s.order.filter((x) => x !== id);
    const docs = { ...s.docs };
    delete docs[id];
    let activeId = s.activeId;
    if (activeId === id) {
      const idx = s.order.indexOf(id);
      activeId = order[Math.min(idx, order.length - 1)] ?? null;
    }
    const closed = doc?.path ? [...s.closed.filter((c) => c.path !== doc.path), { path: doc.path }].slice(-MAX_CLOSED) : s.closed;
    return { docs, order, activeId, closed };
  });
}

export async function closeMany(ids: string[]): Promise<boolean> {
  for (const id of ids) {
    if (!(await closeDoc(id))) return false;
  }
  return true;
}

export const closeAll = () => closeMany([...useDocs.getState().order]);

export function closeOthers(id: string) {
  const { order, docs } = useDocs.getState();
  return closeMany(order.filter((x) => x !== id && !docs[x]?.pinned));
}

export function closeToRight(id: string) {
  const { order, docs } = useDocs.getState();
  return closeMany(order.slice(order.indexOf(id) + 1).filter((x) => !docs[x]?.pinned));
}

export function closeSaved() {
  const { order, docs } = useDocs.getState();
  return closeMany(order.filter((x) => !docs[x]?.dirty && !docs[x]?.pinned));
}

export async function reopenClosed(): Promise<void> {
  const { closed } = useDocs.getState();
  const last = closed[closed.length - 1];
  if (!last) return;
  useDocs.setState({ closed: closed.slice(0, -1) });
  await openFile(last.path);
}

/** Re-read a document from disk, discarding unsaved changes. */
export async function reloadDoc(id: string, opts: { quiet?: boolean; encoding?: TextEncoding } = {}): Promise<void> {
  const doc = getDoc(id);
  if (!doc?.path) return;
  try {
    const file = await ipc.readTextFile(doc.path, opts.encoding);
    const current = getDoc(id);
    if (!current) return;
    const next = { ...metaFromFile(current, file), dirty: false };
    if (registry.has(id)) resetBuffer(id, file.content, { markSaved: true });
    else createBuffer(id, file.content, next);
    useDocs.setState((s) => ({ docs: { ...s.docs, [id]: next } }));
    refreshBufferOptions(id);
    void ipc.deleteRecovery(id).catch(() => {});
    if (!opts.quiet) toast("info", `Reloaded ${docTitle(current)} from disk`);
  } catch (err) {
    reportError(`Could not reload ${docTitle(doc)}`, err);
  }
}

export async function reopenWithEncoding(id: string, encoding: TextEncoding): Promise<void> {
  const doc = getDoc(id);
  if (!doc?.path) return;
  if (doc.dirty) {
    const choice = await ask({
      title: "Reopen with encoding",
      message: `Reopening ${docTitle(doc)} discards your unsaved changes.`,
      buttons: [
        { value: "reopen", label: "Discard and Reopen", variant: "danger" },
        { value: "cancel", label: "Cancel", variant: "ghost" },
      ],
      cancelValue: "cancel",
    });
    if (choice !== "reopen") return;
  }
  await reloadDoc(id, { quiet: true, encoding });
}

/** Change the encoding used for the next save. */
export function setSaveEncoding(id: string, encoding: TextEncoding): void {
  const doc = getDoc(id);
  if (!doc) return;
  const hasBom = encoding.startsWith("utf16") ? true : encoding === "utf8" ? doc.hasBom && doc.encoding === "utf8" : false;
  updateDoc(id, { encoding, hasBom });
  recomputeDirty(id);
  void persistRecovery(id);
}

export function setLineEnding(id: string, lineEnding: LineEnding): void {
  updateDoc(id, { lineEnding, mixedLineEndings: false });
  recomputeDirty(id);
  void persistRecovery(id);
}

export function setDocLanguage(id: string, languageId: string): void {
  updateDoc(id, { languageId });
  void applyLanguage(id, languageId);
}

/** Let the user edit a document that opened read-only (lossy decode or a
 *  read-only file). */
export function allowEditing(id: string): void {
  updateDoc(id, { allowEdit: true });
  refreshBufferOptions(id);
}

export function togglePin(id: string): void {
  const doc = getDoc(id);
  if (!doc) return;
  const pinned = !doc.pinned;
  useDocs.setState((s) => {
    const order = s.order.filter((x) => x !== id);
    // Pinned tabs stay together at the start.
    const pinnedCount = order.filter((x) => s.docs[x]?.pinned).length;
    order.splice(pinnedCount, 0, id);
    return { order, docs: { ...s.docs, [id]: { ...doc, pinned } } };
  });
}

export function moveTab(id: string, toIndex: number): void {
  useDocs.setState((s) => {
    const order = s.order.filter((x) => x !== id);
    order.splice(Math.max(0, Math.min(order.length, toIndex)), 0, id);
    return { order };
  });
}

export function cycleTab(delta: 1 | -1): void {
  const { order, activeId } = useDocs.getState();
  if (order.length < 2 || !activeId) return;
  const i = order.indexOf(activeId);
  activateDoc(order[(i + delta + order.length) % order.length]!);
}

/** Keep open documents pointing at the right file after a rename or move in
 *  the explorer. */
export function onPathMoved(from: string, to: string): void {
  useDocs.setState((s) => {
    let changed = false;
    const docs = { ...s.docs };
    for (const d of Object.values(docs)) {
      if (!d.path) continue;
      const next = rebase(d.path, from, to);
      if (next && next !== d.path) {
        docs[d.id] = { ...d, path: next };
        changed = true;
      }
    }
    return changed ? { docs } : s;
  });
}

/** Documents under a deleted path keep their content and become dirty. */
export function onPathDeleted(path: string): void {
  for (const d of Object.values(useDocs.getState().docs)) {
    if (d.path && rebase(d.path, path, path) !== null) {
      updateDoc(d.id, { conflict: "deleted", dirty: true });
      void persistRecovery(d.id);
    }
  }
}
