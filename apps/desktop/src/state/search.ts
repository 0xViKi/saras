/**
 * Workspace search and replace. The search itself runs natively
 * (`crates/search`, Rust regex syntax); results stream in batches. Open
 * documents are searched from their editor text, not the file on disk, and
 * replacing in them edits the buffer (left unsaved and undoable). Files not
 * open are rewritten on disk, each only if unchanged since the search.
 */
import { create } from "zustand";
import type { FileMatches, SearchMatch, SearchOverride, SearchQuery, SearchSummary } from "@saras/shared-types";
import { EditorSelection, EditorView } from "@saras/editor";
import { ipc } from "../ipc/client";
import { findDocByPath, openFile, useDocs } from "../documents";
import { registry } from "./docRegistry";
import { useWorkspace } from "./workspace";
import { getSetting } from "../settings/store";
import { isWithin } from "../lib/paths";
import { ask, reportError, toast } from "./ui";

export interface SearchForm {
  pattern: string;
  replacement: string;
  isRegex: boolean;
  caseSensitive: boolean;
  wholeWord: boolean;
  include: string;
  exclude: string;
  /** Apply ignore files and the `search.exclude` setting. */
  useExcludes: boolean;
  showReplace: boolean;
  showDetails: boolean;
}

export interface SearchStore extends SearchForm {
  status: "idle" | "running" | "done" | "error";
  error: string | null;
  files: FileMatches[];
  summary: SearchSummary | null;
  collapsed: Record<string, true>;
  /** Bumped to ask the view to focus (and select) the search input. */
  focusToken: number;
  /** Flat index of the result last opened with Next/Previous Result. */
  cursor: number;
}

const FORM: SearchForm = {
  pattern: "",
  replacement: "",
  isRegex: false,
  caseSensitive: false,
  wholeWord: false,
  include: "",
  exclude: "",
  useExcludes: true,
  showReplace: false,
  showDetails: false,
};

export const useSearch = create<SearchStore>(() => ({
  ...FORM,
  status: "idle",
  error: null,
  files: [],
  summary: null,
  collapsed: {},
  focusToken: 0,
  cursor: -1,
}));

const set = useSearch.setState;
const get = useSearch.getState;

/** What the current results were computed with. */
interface Run {
  id: number;
  root: string;
  query: SearchQuery;
  /** Editor text of each open document at search time, by path. */
  snapshots: Map<string, { docId: string; text: string }>;
}

let seq = 0;
let last: Run | null = null;
let pending: Promise<void> | null = null;
let debounce: ReturnType<typeof setTimeout> | undefined;

/** Split a comma-separated glob list, leaving commas inside `{a,b}` alone. */
export function splitGlobs(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of text) {
    if (ch === "{") depth++;
    else if (ch === "}") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((g) => g.trim()).filter(Boolean);
}

export function buildQuery(form: SearchForm): SearchQuery {
  const excludes = splitGlobs(form.exclude);
  if (form.useExcludes) excludes.push(...splitGlobs(getSetting("search.exclude")));
  return {
    pattern: form.pattern,
    isRegex: form.isRegex,
    caseSensitive: form.caseSensitive,
    wholeWord: form.wholeWord,
    include: splitGlobs(form.include),
    exclude: excludes,
    useIgnoreFiles: form.useExcludes && getSetting("search.useIgnoreFiles"),
    includeHidden: getSetting("search.includeHidden"),
    replacement: form.showReplace ? form.replacement : null,
    maxResults: getSetting("search.maxResults"),
    maxFileBytes: getSetting("search.maxFileSize") * 1024 * 1024,
  };
}

const byPath = (a: FileMatches, b: FileMatches) => a.relative.localeCompare(b.relative);

export function updateForm(patch: Partial<SearchForm>): void {
  set(patch);
  const affectsResults = Object.keys(patch).some((k) => k !== "showDetails");
  if (!affectsResults) return;
  // Showing replace without replacement text changes nothing visible yet.
  if (Object.keys(patch).length === 1 && "showReplace" in patch && !get().replacement) return;
  clearTimeout(debounce);
  if (getSetting("search.searchOnType")) debounce = setTimeout(() => void runSearch(), 300);
}

export function clearResults(): void {
  clearTimeout(debounce);
  if (last) void ipc.cancelSearch(last.id).catch(() => {});
  last = null;
  seq++;
  set({ status: "idle", error: null, files: [], summary: null, collapsed: {}, cursor: -1 });
}

export function cancelSearch(): void {
  if (last && get().status === "running") void ipc.cancelSearch(last.id).catch(() => {});
}

export function runSearch(): Promise<void> {
  clearTimeout(debounce);
  const form = get();
  const root = useWorkspace.getState().root;
  if (!form.pattern) {
    clearResults();
    return Promise.resolve();
  }
  if (!root) {
    set({ status: "error", error: "Open a folder to search its files.", files: [], summary: null });
    return Promise.resolve();
  }
  const id = ++seq;
  const query = buildQuery(form);
  const overrides: SearchOverride[] = [];
  const snapshots = new Map<string, { docId: string; text: string }>();
  for (const doc of Object.values(useDocs.getState().docs)) {
    if (!doc.path || doc.status !== "ready" || !registry.has(doc.id) || !isWithin(root, doc.path)) continue;
    const text = registry.text(doc.id);
    if (text === undefined) continue;
    overrides.push({ path: doc.path, content: text });
    snapshots.set(doc.path, { docId: doc.id, text });
  }
  last = { id, root, query, snapshots };
  set({ status: "running", error: null, files: [], summary: null, cursor: -1 });

  pending = ipc
    .searchWorkspace(root, query, overrides, id, (event) => {
      if (id !== seq || event.kind !== "files") return;
      set((s) => ({ files: [...s.files, ...event.files].sort(byPath) }));
    })
    .then((summary) => {
      if (id === seq) set({ status: "done", summary });
    })
    .catch((err: unknown) => {
      if (id !== seq) return;
      set({ status: "error", error: err instanceof Error ? err.message : String(err) });
    })
    .finally(() => {
      if (id === seq) pending = null;
    });
  return pending;
}

function formChangedSinceRun(): boolean {
  if (!last) return true;
  return JSON.stringify(buildQuery(get())) !== JSON.stringify(last.query);
}

// ---- Opening results ------------------------------------------------------

/** Document range of a match (clamped to the document). */
function matchRange(docId: string, m: SearchMatch): { from: number; to: number } | null {
  const state = registry.state(docId);
  if (!state) return null;
  const { doc } = state;
  const pos = (line: number, col: number) => {
    if (line > doc.lines) return doc.length;
    const l = doc.line(line);
    return Math.min(l.from + col, l.to);
  };
  return { from: pos(m.line, m.col), to: pos(m.endLine, m.endCol) };
}

export async function openMatch(file: FileMatches, m: SearchMatch, focusEditor = true): Promise<void> {
  const docId = await openFile(file.path);
  if (!docId) return;
  // The buffer is created asynchronously when the file was not open.
  for (let i = 0; i < 100 && !registry.activeView(); i++) await new Promise((r) => setTimeout(r, 20));
  const view = registry.activeView();
  const range = matchRange(docId, m);
  if (!view || !range) return;
  view.dispatch({
    selection: EditorSelection.single(range.from, range.to),
    effects: EditorView.scrollIntoView(range.from, { y: "center" }),
  });
  if (focusEditor) view.focus();
}

/** Open the next (or previous) result after the last one opened. */
export async function stepResult(dir: 1 | -1): Promise<void> {
  const flat = get().files.flatMap((file) => file.matches.map((m) => ({ file, m })));
  if (!flat.length) return;
  const cursor = (get().cursor + dir + flat.length) % flat.length;
  set({ cursor });
  const { file, m } = flat[cursor]!;
  await openMatch(file, m);
}

export function toggleCollapsed(path: string): void {
  set((s) => {
    const collapsed = { ...s.collapsed };
    if (collapsed[path]) delete collapsed[path];
    else collapsed[path] = true;
    return { collapsed };
  });
}

export function collapseAll(): void {
  set((s) => ({ collapsed: Object.fromEntries(s.files.map((f) => [f.path, true as const])) }));
}

export function dismissFile(path: string): void {
  set((s) => ({ files: s.files.filter((f) => f.path !== path) }));
}

// ---- Replacing ------------------------------------------------------------

interface ReplaceReport {
  replaced: number;
  files: number;
  inEditors: number;
  skipped: string[];
}

/** Apply a file's replacements to its open editor in one undoable step. */
function replaceInBuffer(file: FileMatches, snapshot: { docId: string; text: string }): number | string {
  const doc = findDocByPath(file.path);
  if (!doc || doc.id !== snapshot.docId || !registry.has(doc.id)) return "the editor was closed";
  if (registry.text(doc.id) !== snapshot.text) return "it was edited after the search";
  const changes = file.matches.flatMap((m) => {
    const r = matchRange(doc.id, m);
    return r && m.replacement !== null ? [{ ...r, insert: m.replacement }] : [];
  });
  if (!changes.length) return 0;
  registry.dispatch(doc.id, { changes, userEvent: "input.replace.all" });
  return changes.length;
}

async function replaceFiles(files: FileMatches[]): Promise<ReplaceReport | null> {
  const run = last;
  if (!run || run.query.replacement === null) return null;
  const report: ReplaceReport = { replaced: 0, files: 0, inEditors: 0, skipped: [] };
  const onDisk = [];
  for (const file of files) {
    const snapshot = run.snapshots.get(file.path);
    if (snapshot) {
      const r = replaceInBuffer(file, snapshot);
      if (typeof r === "string") report.skipped.push(`${file.relative}: ${r}`);
      else if (r > 0) {
        report.replaced += r;
        report.files++;
        report.inEditors++;
      }
    } else if (file.stamp) {
      // A file opened in an editor after the search: replace in the editor
      // would ignore its edits, and writing the disk would bypass them.
      if (findDocByPath(file.path)) report.skipped.push(`${file.relative}: it was opened after the search`);
      else onDisk.push({ path: file.path, stamp: file.stamp });
    }
  }
  if (onDisk.length) {
    const results = await ipc.replaceInFiles(run.query, onDisk);
    const rel = (p: string) => files.find((f) => f.path === p)?.relative ?? p;
    for (const r of results) {
      if (r.outcome === "replaced") {
        report.replaced += r.replaced;
        report.files++;
      } else if (r.outcome === "changed") report.skipped.push(`${rel(r.path)}: it changed on disk after the search`);
      else if (r.outcome === "unsafe" || r.outcome === "failed") report.skipped.push(`${rel(r.path)}: ${r.message ?? "failed"}`);
      else if (r.outcome === "no-matches") report.skipped.push(`${rel(r.path)}: no matches left`);
    }
  }
  return report;
}

async function confirmAndReplace(select: (all: FileMatches[]) => FileMatches[]): Promise<void> {
  if (pending) await pending;
  // Results on screen may be for an earlier form (typing is debounced):
  // search again so what is confirmed is what will be replaced.
  if (formChangedSinceRun()) await runSearch();
  const files = select(get().files);
  if (!files.length) return;
  const run = last;
  if (!run) return;
  const count = files.reduce((n, f) => n + f.matches.length, 0);
  const open = files.filter((f) => run.snapshots.has(f.path)).length;
  const closed = files.length - open;
  const what = `${count} occurrence${count === 1 ? "" : "s"} in ${files.length} file${files.length === 1 ? "" : "s"}`;
  const detail = [
    open ? `${open} file${open === 1 ? " is" : "s are"} open in an editor: the change is made there, left unsaved, and can be undone.` : "",
    closed ? `${closed} file${closed === 1 ? " is" : "s are"} written to disk now. This cannot be undone with Undo.` : "",
    get().summary?.truncated ? "The search stopped at the result limit, so more matches may exist that will not be replaced." : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  const choice = await ask({
    title: "Replace in files",
    message: `Replace ${what} with “${get().replacement}”?`,
    detail,
    buttons: [
      { value: "cancel", label: "Cancel", variant: "secondary" },
      { value: "replace", label: "Replace", variant: closed ? "danger" : "primary" },
    ],
    cancelValue: "cancel",
  });
  if (choice !== "replace") return;
  try {
    const report = await replaceFiles(files);
    if (!report) return;
    const message =
      `Replaced ${report.replaced} occurrence${report.replaced === 1 ? "" : "s"} in ${report.files} file${report.files === 1 ? "" : "s"}` +
      (report.inEditors ? ` (${report.inEditors} unsaved in editors)` : "") +
      ".";
    if (report.skipped.length) {
      toast("warning", `${message} Skipped ${report.skipped.length}.`, report.skipped.slice(0, 5).join("\n") + (report.skipped.length > 5 ? "\n…" : ""), 9000);
    } else {
      toast("success", message);
    }
  } catch (err) {
    reportError("Replace failed", err);
  }
  await runSearch();
}

export const replaceAll = (): Promise<void> => confirmAndReplace((all) => all);
export const replaceInFile = (path: string): Promise<void> =>
  confirmAndReplace((all) => all.filter((f) => f.path === path));

/** Open the search view's input, seeded from the editor selection. */
export function focusSearch(opts: { replace?: boolean } = {}): void {
  const patch: Partial<SearchForm> = {};
  if (opts.replace) patch.showReplace = true;
  if (getSetting("search.seedWithSelection")) {
    const state = registry.activeView()?.state;
    const sel = state?.selection.main;
    if (state && sel && !sel.empty) {
      const text = state.sliceDoc(sel.from, sel.to);
      if (!text.includes("\n") && text.length <= 500) {
        patch.pattern = get().isRegex ? text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : text;
      }
    }
  }
  const rerun = patch.pattern !== undefined && (patch.pattern !== get().pattern || get().status === "idle");
  set((s) => ({ ...patch, focusToken: s.focusToken + 1 }));
  if (rerun) void runSearch();
}
