/**
 * Large-file mode, front-end side. The text stays on disk; this module keeps
 * a small page cache of the lines on screen, the undo history of line
 * edits, and search results. Native code holds the line index and the
 * piece table (crates/large-file).
 */
import type { IndexProgress, LargeFileInfo, LargeLine, LargeMatch, LargeSearchSummary } from "@saras/shared-types";
import { create } from "zustand";
import { docTitle, getDoc, updateDoc } from "../documents";
import { viewerHooks } from "../documents/viewers";
import { ipc } from "../ipc/client";
import { AppError } from "../ipc/errors";
import { dirname } from "../lib/paths";
import { ask, reportError, toast } from "./ui";

export const PAGE = 256;
const MAX_PAGES = 64;

interface Edit {
  start: number;
  /** Lines to remove when applying this edit. */
  deleteCount: number;
  lines: string[];
}

export interface LargeSearchState {
  pattern: string;
  isRegex: boolean;
  caseSensitive: boolean;
  wholeWord: boolean;
  running: boolean;
  matches: LargeMatch[];
  linesSearched: number;
  summary: LargeSearchSummary | null;
  error: string | null;
  /** Index of the current match. */
  current: number;
}

export interface LargeDoc {
  sessionId: number | null;
  info: LargeFileInfo | null;
  totalLines: number;
  indexing: boolean;
  indexedBytes: number;
  error: string | null;
  saving: { written: number; total: number } | null;
  /** Bumped whenever cached lines become stale. */
  version: number;
  undo: Edit[];
  redo: Edit[];
  search: LargeSearchState;
}

const EMPTY_SEARCH: LargeSearchState = {
  pattern: "",
  isRegex: false,
  caseSensitive: false,
  wholeWord: false,
  running: false,
  matches: [],
  linesSearched: 0,
  summary: null,
  error: null,
  current: -1,
};

export const useLargeFiles = create<{ docs: Record<string, LargeDoc> }>(() => ({ docs: {} }));

/** Pages of lines per document, keyed by page index. */
const caches = new Map<string, { version: number; pages: Map<number, LargeLine[]>; pending: Set<number> }>();
/** Re-render signal for components when pages arrive. */
export const usePageTick = create<{ tick: number }>(() => ({ tick: 0 }));

export function largeDoc(docId: string): LargeDoc | undefined {
  return useLargeFiles.getState().docs[docId];
}

function patch(docId: string, p: Partial<LargeDoc> | ((d: LargeDoc) => Partial<LargeDoc>)): void {
  useLargeFiles.setState((s) => {
    const d = s.docs[docId];
    if (!d) return s;
    return { docs: { ...s.docs, [docId]: { ...d, ...(typeof p === "function" ? p(d) : p) } } };
  });
}

function patchSearch(docId: string, p: Partial<LargeSearchState>): void {
  patch(docId, (d) => ({ search: { ...d.search, ...p } }));
}

function invalidate(docId: string): void {
  caches.delete(docId);
  patch(docId, (d) => ({ version: d.version + 1 }));
}

function onIndexProgress(docId: string, p: IndexProgress): void {
  const d = largeDoc(docId);
  if (!d) return;
  if (p.error && p.error !== "cancelled") {
    patch(docId, { error: `Indexing failed: ${p.error}`, indexing: false });
    return;
  }
  patch(docId, { totalLines: Math.max(p.lines, p.done ? 0 : d.totalLines), indexing: !p.done, indexedBytes: p.scanned });
  if (p.done) {
    // The last page may have been read before the end was known.
    const cache = caches.get(docId);
    if (cache) for (const k of [...cache.pages.keys()]) if ((k + 1) * PAGE >= p.lines - PAGE) cache.pages.delete(k);
    usePageTick.setState((t) => ({ tick: t.tick + 1 }));
  }
}

/** Start a large-file session for a document (once). */
export async function openLarge(docId: string): Promise<void> {
  if (largeDoc(docId)) return;
  const doc = getDoc(docId);
  if (!doc?.path) return;
  useLargeFiles.setState((s) => ({
    docs: {
      ...s.docs,
      [docId]: {
        sessionId: null,
        info: null,
        totalLines: 0,
        indexing: true,
        indexedBytes: 0,
        error: null,
        saving: null,
        version: 0,
        undo: [],
        redo: [],
        search: EMPTY_SEARCH,
      },
    },
  }));
  try {
    const opened = await ipc.largeOpen(doc.path, (p) => onIndexProgress(docId, p));
    if (!largeDoc(docId)) {
      void ipc.largeClose(opened.id).catch(() => undefined);
      return;
    }
    patch(docId, { sessionId: opened.id, info: opened.info });
    updateDoc(docId, { encoding: opened.info.encoding, hasBom: opened.info.hasBom, lineEnding: opened.info.lineEnding, stamp: opened.info.stamp });
    // Read the first page right away: lines can be read before indexing ends.
    const first = await ipc.largeRead(opened.id, 0, PAGE);
    cachePage(docId, 0, first.lines);
    patch(docId, (d) => ({ totalLines: Math.max(d.totalLines, first.totalLines), indexing: first.indexing && d.indexing }));
  } catch (err) {
    patch(docId, { error: AppError.from(err).message, indexing: false });
  }
}

function cachePage(docId: string, page: number, lines: LargeLine[]): void {
  const d = largeDoc(docId);
  if (!d) return;
  let cache = caches.get(docId);
  if (!cache || cache.version !== d.version) {
    cache = { version: d.version, pages: new Map(), pending: new Set() };
    caches.set(docId, cache);
  }
  cache.pages.set(page, lines);
  if (cache.pages.size > MAX_PAGES) cache.pages.delete(cache.pages.keys().next().value!);
  usePageTick.setState((t) => ({ tick: t.tick + 1 }));
}

/** A line if it is cached; otherwise starts loading its page and returns
 *  undefined. */
export function getLine(docId: string, line: number): LargeLine | undefined {
  const d = largeDoc(docId);
  if (!d || d.sessionId === null) return undefined;
  const page = Math.floor(line / PAGE);
  let cache = caches.get(docId);
  if (!cache || cache.version !== d.version) {
    cache = { version: d.version, pages: new Map(), pending: new Set() };
    caches.set(docId, cache);
  }
  const lines = cache.pages.get(page);
  if (lines) {
    // Keep recently used pages: re-insert at the end.
    cache.pages.delete(page);
    cache.pages.set(page, lines);
    return lines[line - page * PAGE];
  }
  if (!cache.pending.has(page)) {
    cache.pending.add(page);
    const version = d.version;
    const session = d.sessionId;
    ipc
      .largeRead(session, page * PAGE, PAGE)
      .then((chunk) => {
        const now = largeDoc(docId);
        if (!now || now.version !== version) return;
        cachePage(docId, page, chunk.lines);
        if (chunk.totalLines > now.totalLines) patch(docId, { totalLines: chunk.totalLines });
      })
      .catch((err) => {
        const e = AppError.from(err);
        if (e.kind === "conflict") patch(docId, { error: "The file was changed by another program. Reopen it to see the new content." });
      })
      .finally(() => caches.get(docId)?.pending.delete(page));
  }
  return undefined;
}

function markDirty(docId: string): void {
  const d = largeDoc(docId);
  updateDoc(docId, { dirty: !!d && d.undo.length > 0 });
}

/** Replace lines; recorded for undo. */
export async function replaceLines(docId: string, start: number, deleteCount: number, lines: string[]): Promise<boolean> {
  const d = largeDoc(docId);
  if (!d || d.sessionId === null) return false;
  if (d.indexing) {
    toast("info", "Still indexing", "Editing is available when the whole file has been indexed.");
    return false;
  }
  try {
    const r = await ipc.largeReplace(d.sessionId, start, deleteCount, lines);
    patch(docId, (cur) => ({
      totalLines: r.totalLines,
      undo: [...cur.undo, { start, deleteCount: lines.length, lines: r.removed }].slice(-500),
      redo: [],
    }));
    invalidate(docId);
    markDirty(docId);
    return true;
  } catch (err) {
    reportError("Could not change the line", err);
    return false;
  }
}

async function applyHistory(docId: string, from: "undo" | "redo"): Promise<number | null> {
  const d = largeDoc(docId);
  if (!d || d.sessionId === null) return null;
  const stack = d[from];
  const edit = stack[stack.length - 1];
  if (!edit) return null;
  try {
    const r = await ipc.largeReplace(d.sessionId, edit.start, edit.deleteCount, edit.lines);
    const inverse: Edit = { start: edit.start, deleteCount: edit.lines.length, lines: r.removed };
    const other = from === "undo" ? "redo" : "undo";
    patch(docId, (cur) => ({ totalLines: r.totalLines, [from]: cur[from].slice(0, -1), [other]: [...cur[other], inverse] }));
    invalidate(docId);
    markDirty(docId);
    return edit.start;
  } catch (err) {
    reportError(from === "undo" ? "Could not undo" : "Could not redo", err);
    return null;
  }
}

export const undoLarge = (docId: string) => applyHistory(docId, "undo");
export const redoLarge = (docId: string) => applyHistory(docId, "redo");

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

export function setSearchOptions(docId: string, p: Partial<Pick<LargeSearchState, "pattern" | "isRegex" | "caseSensitive" | "wholeWord">>): void {
  patchSearch(docId, p);
}

export async function runLargeSearch(docId: string): Promise<void> {
  const d = largeDoc(docId);
  if (!d || d.sessionId === null) return;
  const s = d.search;
  if (!s.pattern) {
    patchSearch(docId, { matches: [], summary: null, current: -1, error: null });
    return;
  }
  if (s.running) await ipc.largeCancel(d.sessionId).catch(() => undefined);
  patchSearch(docId, { running: true, matches: [], linesSearched: 0, summary: null, error: null, current: -1 });
  try {
    const summary = await ipc.largeSearch(
      d.sessionId,
      { pattern: s.pattern, isRegex: s.isRegex, caseSensitive: s.caseSensitive, wholeWord: s.wholeWord, maxResults: 10000 },
      (batch) => {
        const cur = largeDoc(docId)?.search;
        if (!cur) return;
        patchSearch(docId, { matches: cur.matches.concat(batch.matches), linesSearched: batch.linesSearched });
      },
    );
    patchSearch(docId, { running: false, summary });
  } catch (err) {
    patchSearch(docId, { running: false, error: AppError.from(err).message });
  }
}

export function cancelLargeSearch(docId: string): void {
  const d = largeDoc(docId);
  if (d?.sessionId != null && d.search.running) void ipc.largeCancel(d.sessionId).catch(() => undefined);
}

/** Move to the next or previous match after `fromLine`; returns it. */
export function stepMatch(docId: string, delta: 1 | -1, fromLine: number): LargeMatch | null {
  const s = largeDoc(docId)?.search;
  if (!s || s.matches.length === 0) return null;
  let i = s.current;
  if (i < 0 || s.matches[i]?.line !== fromLine) {
    i = delta > 0 ? s.matches.findIndex((m) => m.line >= fromLine) : findLastIndex(s.matches, (m) => m.line <= fromLine);
    if (i < 0) i = delta > 0 ? 0 : s.matches.length - 1;
    else if (s.matches[i]!.line === fromLine && s.current >= 0) i = (i + delta + s.matches.length) % s.matches.length;
  } else {
    i = (i + delta + s.matches.length) % s.matches.length;
  }
  patchSearch(docId, { current: i });
  return s.matches[i] ?? null;
}

function findLastIndex<T>(a: T[], f: (x: T) => boolean): number {
  for (let i = a.length - 1; i >= 0; i--) if (f(a[i]!)) return i;
  return -1;
}

/* ------------------------------------------------------------------ */
/* Save and close                                                      */
/* ------------------------------------------------------------------ */

async function saveLarge(docId: string, opts: { saveAs?: boolean; quiet?: boolean }): Promise<boolean> {
  const d = largeDoc(docId);
  const doc = getDoc(docId);
  // Auto save never rewrites a large file in the background.
  if (!d || !doc || d.sessionId === null || opts.quiet) return false;
  if (d.indexing) {
    toast("info", "Still indexing", "Saving is available when the whole file has been indexed.");
    return false;
  }
  let target: string | null = null;
  if (opts.saveAs) {
    target = await ipc.saveAsDialog(docTitle(doc), doc.path ? dirname(doc.path) : undefined);
    if (!target) return false;
  } else if (!doc.dirty) {
    return true;
  }
  updateDoc(docId, { saving: true });
  patch(docId, { saving: { written: 0, total: d.info?.size ?? 0 } });
  try {
    const info = await ipc.largeSave(d.sessionId, target, (p) => patch(docId, { saving: p }));
    patch(docId, { info, undo: [], redo: [], indexing: true, totalLines: 0 });
    invalidate(docId);
    updateDoc(docId, { dirty: false, stamp: info.stamp, ...(target ? { path: info.path } : {}) });
    toast("success", `Saved ${docTitle(getDoc(docId) ?? doc)}`);
    return true;
  } catch (err) {
    const e = AppError.from(err);
    if (e.kind === "conflict") {
      toast("danger", "The file changed on disk", "It was modified by another program after it was opened, so it was not overwritten. Save As to keep your edits in another file.");
    } else {
      reportError(`Could not save ${docTitle(doc)}`, e);
    }
    return false;
  } finally {
    updateDoc(docId, { saving: false });
    patch(docId, { saving: null });
  }
}

export function cancelLargeSave(docId: string): void {
  const d = largeDoc(docId);
  if (d?.sessionId != null && d.saving) void ipc.largeCancel(d.sessionId).catch(() => undefined);
}

function closeLarge(docId: string): void {
  const d = largeDoc(docId);
  if (d?.sessionId != null) void ipc.largeClose(d.sessionId).catch(() => undefined);
  caches.delete(docId);
  useLargeFiles.setState((s) => {
    const docs = { ...s.docs };
    delete docs[docId];
    return { docs };
  });
}

/** Discard edits and re-read the file from disk. */
export async function reloadLarge(docId: string): Promise<void> {
  const doc = getDoc(docId);
  if (doc?.dirty) {
    const choice = await ask({
      title: "Discard changes?",
      message: `Reload ${docTitle(doc)} from disk and discard your edits?`,
      buttons: [
        { value: "reload", label: "Discard and Reload", variant: "danger" },
        { value: "cancel", label: "Cancel", variant: "ghost" },
      ],
      cancelValue: "cancel",
    });
    if (choice !== "reload") return;
  }
  closeLarge(docId);
  updateDoc(docId, { dirty: false });
  await openLarge(docId);
}

viewerHooks.save = saveLarge;
viewerHooks.close = (id) => {
  if (largeDoc(id)) closeLarge(id);
};
