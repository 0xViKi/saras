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
import { adjacentGroup, groupIds, removeGroup, splitGroup, type SplitSide } from "./layoutTree";
import { dropDocTimers, persistRecovery, recomputeDirty } from "./changes";
import { saveDoc } from "./save";
import { viewerHooks } from "./viewers";
import { derive, docTitle, findDocByPath, getDoc, groupsOf, updateDoc, useDocs, type DiffSide, type DiffSpec, type DocMeta, type ToolId, type EditorGroup, type ViewerKind } from "./store";

const MAX_CLOSED = 30;

export function languageForPath(path: string): string {
  return detectLanguage(basename(path))?.name ?? PLAIN_TEXT_ID;
}

/** Largest file the text editor opens, in bytes. */
function editorLimit(): number {
  return getSetting("files.editorSizeLimit") * 1024 * 1024;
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
    viewer: null,
    diff: null,
    tool: null,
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

function withTab(group: EditorGroup, id: string, activate: boolean, index?: number): EditorGroup {
  if (group.tabs.includes(id)) return activate ? { ...group, activeId: id } : group;
  const tabs = [...group.tabs];
  const at = index ?? (group.activeId ? tabs.indexOf(group.activeId) + 1 : tabs.length);
  tabs.splice(Math.max(0, Math.min(tabs.length, at)), 0, id);
  return { ...group, tabs, activeId: activate || !group.activeId ? id : group.activeId };
}

/** Add a tab for `id` to a group (after its active tab). */
function addTab(groupId: string, id: string, activate: boolean, index?: number): void {
  useDocs.setState((s) => {
    const group = s.groups[groupId];
    if (!group) return s;
    return derive({ ...s, groups: { ...s.groups, [groupId]: withTab(group, id, activate, index) } });
  });
}

/** Insert a new document with a tab in a group. */
function insertDoc(meta: DocMeta, activate: boolean, groupId: string): void {
  useDocs.setState((s) => ({ docs: { ...s.docs, [meta.id]: meta } }));
  addTab(groupId, meta.id, activate);
}

function targetGroup(groupId: string | undefined): string {
  const s = useDocs.getState();
  return groupId && s.groups[groupId] ? groupId : s.activeGroupId;
}

export interface OpenOptions {
  activate?: boolean;
  /** Group to open in; the active group by default. */
  groupId?: string;
  /** Restore a previous session's document id, selection and scroll. */
  restore?: { id: string; selection?: { anchor: number; head: number }; scrollTop?: number; pinned?: boolean; languageId?: string };
  /** Unsaved text recovered after a crash, applied over the disk content. */
  recovered?: string;
  /** Open in a viewer instead of the text editor. */
  viewer?: ViewerKind;
}

function diffKey(spec: DiffSpec): string {
  const side = (d: DiffSide) => (d.kind === "git" ? `git:${d.root}:${d.rev ?? ":"}:${d.path}` : d.kind === "file" ? `file:${d.path}` : d.kind === "disk" ? `disk:${d.path}` : "empty");
  return `${side(spec.left)}|${side(spec.right)}`;
}

/** Open a comparison in a tab, or focus it if it is already open. */
export function openDiff(spec: DiffSpec, opts: { groupId?: string } = {}): string {
  const groupId = targetGroup(opts.groupId);
  const key = diffKey(spec);
  const existing = Object.values(useDocs.getState().docs).find((d) => d.diff && diffKey(d.diff) === key);
  if (existing) {
    addTab(groupId, existing.id, true);
    activateDoc(existing.id, groupId);
    return existing.id;
  }
  const id = newId();
  const meta = baseMeta(id, null);
  meta.status = "viewer";
  meta.viewer = "diff";
  meta.diff = spec;
  meta.languageId = spec.languageId;
  insertDoc(meta, true, groupId);
  activateDoc(id, groupId);
  return id;
}

/** Open a developer tool tab, or focus the one already open. */
export function openTool(id: ToolId, opts: { source?: string | null; title?: string | null; groupId?: string } = {}): string {
  const source = opts.source ?? null;
  const existing = Object.values(useDocs.getState().docs).find((d) => d.tool?.id === id && d.tool.source === source);
  const groupId = targetGroup(opts.groupId);
  if (existing) {
    addTab(groupId, existing.id, true);
    activateDoc(existing.id, groupId);
    return existing.id;
  }
  const docId = newId();
  const meta = baseMeta(docId, null);
  meta.status = "viewer";
  meta.viewer = "tool";
  meta.tool = { id, source, title: opts.title ?? null };
  insertDoc(meta, true, groupId);
  activateDoc(docId, groupId);
  return docId;
}

/** Open a file in a tab, or focus it if it is already open. */
export async function openFile(path: string, opts: OpenOptions = {}): Promise<string | null> {
  const activate = opts.activate ?? true;
  const groupId = targetGroup(opts.groupId);
  const existing = findDocByPath(path);
  if (existing) {
    // Already open: show it in the target group too (sharing its buffer).
    addTab(groupId, existing.id, activate);
    if (activate) activateDoc(existing.id, groupId);
    return existing.id;
  }
  const id = opts.restore?.id ?? newId();
  const meta = baseMeta(id, path);
  if (opts.restore?.languageId) meta.languageId = opts.restore.languageId;
  meta.pinned = opts.restore?.pinned ?? false;
  if (opts.viewer) {
    meta.status = "viewer";
    meta.viewer = opts.viewer;
  }
  insertDoc(meta, activate, groupId);
  if (activate) activateDoc(id, groupId);
  if (opts.viewer) return id;

  try {
    const file = await ipc.readTextFile(path, undefined, editorLimit());
    if (!getDoc(id)) return null; // closed while loading
    const ready = metaFromFile(getDoc(id)!, file);
    // Create the buffer before publishing "ready", so renderers never see a
    // ready document without text.
    createBuffer(id, groupsOf(id)[0] ?? groupId, file.content, ready, opts.restore?.selection);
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
      createBuffer(id, groupsOf(id)[0] ?? groupId, "", meta2);
      useDocs.setState((s) => ({ docs: { ...s.docs, [id]: meta2 } }));
      registry.dispatch(id, { changes: { from: 0, insert: opts.recovered } });
      registry.setSavedText(id, registry.state(id)!.doc.slice(0, 0));
      updateDoc(id, { dirty: true });
      return id;
    }
    // Files the text editor cannot hold open in a viewer instead.
    if (e.kind === "tooLarge" && getSetting("files.largeFileMode")) {
      updateDoc(id, { status: "viewer", viewer: "large" });
      return id;
    }
    if (e.kind === "binary") {
      updateDoc(id, { status: "viewer", viewer: "hex" });
      return id;
    }
    updateDoc(id, { status: "error", error: { kind: e.kind, message: e.message } });
    return id;
  }
}

/** Reopen an open file in a viewer (or back in the text editor). Refuses
 *  if the document has unsaved changes. */
export async function reopenAs(id: string, viewer: ViewerKind | null): Promise<void> {
  const doc = getDoc(id);
  if (!doc?.path) return;
  if (doc.dirty) {
    toast("warning", "Save or revert the changes first", `${docTitle(doc)} has unsaved changes.`);
    return;
  }
  const path = doc.path;
  const groupId = groupsOf(id)[0];
  const index = groupId ? (useDocs.getState().groups[groupId]?.tabs.indexOf(id) ?? -1) : -1;
  removeDoc(id);
  const newIdValue = await openFile(path, { groupId, viewer: viewer ?? undefined });
  if (newIdValue && groupId && index >= 0) {
    useDocs.setState((s) => {
      const g = s.groups[groupId];
      if (!g) return s;
      const tabs = g.tabs.filter((t) => t !== newIdValue);
      tabs.splice(Math.min(index, tabs.length), 0, newIdValue);
      return { groups: { ...s.groups, [groupId]: { ...g, tabs } } };
    });
  }
}

function nextUntitledIndex(): number {
  const used = new Set(Object.values(useDocs.getState().docs).map((d) => d.untitledIndex));
  let n = 1;
  while (used.has(n)) n++;
  return n;
}

/** Create an empty untitled document. */
export function newUntitled(
  opts: { content?: string; id?: string; untitledIndex?: number; languageId?: string; groupId?: string; activate?: boolean } = {},
): string {
  const id = opts.id ?? newId();
  const groupId = targetGroup(opts.groupId);
  const meta: DocMeta = {
    ...baseMeta(id, null),
    untitledIndex: opts.untitledIndex ?? nextUntitledIndex(),
    languageId: opts.languageId ?? PLAIN_TEXT_ID,
    status: "ready",
  };
  insertDoc(meta, opts.activate ?? true, groupId);
  createBuffer(id, groupId, "", meta);
  if (opts.activate ?? true) activateDoc(id, groupId);
  if (opts.content) {
    registry.dispatch(id, { changes: { from: 0, insert: opts.content } });
    updateDoc(id, { dirty: true });
  }
  return id;
}

/** Make `id` the active tab of a group (by default the active group if
 *  it has the tab, else the first group that does) and focus that group. */
export function activateDoc(id: string, groupId?: string): void {
  const s = useDocs.getState();
  if (!s.docs[id]) return;
  const g =
    groupId && s.groups[groupId]?.tabs.includes(id)
      ? groupId
      : s.groups[s.activeGroupId]?.tabs.includes(id)
        ? s.activeGroupId
        : groupsOf(id)[0];
  if (!g) return;
  const prev = s.activeId;
  if (s.activeGroupId === g && s.groups[g]!.activeId === id) return;
  useDocs.setState((st) => derive({ ...st, activeGroupId: g, groups: { ...st.groups, [g]: { ...st.groups[g]!, activeId: id } } }));
  autoSaveOnLeave(prev);
}

function autoSaveOnLeave(prev: string | null): void {
  const now = useDocs.getState().activeId;
  if (prev && prev !== now && getSetting("files.autoSave") === "onFocusChange") {
    const p = getDoc(prev);
    if (p?.dirty && p.path && !p.conflict) void saveDoc(prev, { quiet: true });
  }
}

/** Focus a group (keyboard focus moves to its editor). */
export function focusGroup(groupId: string): void {
  const s = useDocs.getState();
  if (!s.groups[groupId] || s.activeGroupId === groupId) return;
  const prev = s.activeId;
  useDocs.setState((st) => derive({ ...st, activeGroupId: groupId }));
  registry.setFocusedGroup(groupId);
  autoSaveOnLeave(prev);
}

export function focusGroupAt(index: number): void {
  const ids = groupIds(useDocs.getState().layout);
  const g = ids[index];
  if (g) focusGroup(g);
}

export function focusAdjacentGroup(delta: number): void {
  const s = useDocs.getState();
  const g = adjacentGroup(s.layout, s.activeGroupId, delta);
  if (g) focusGroup(g);
}

let groupCounter = 1;
function newGroupId(): string {
  const s = useDocs.getState();
  let id: string;
  do id = `g${++groupCounter}`;
  while (s.groups[id]);
  return id;
}

/** Split a group, opening its active document in the new group (as VS
 *  Code's "Split Editor" does). Returns the new group id. */
export function splitEditor(side: SplitSide, fromGroup?: string, withDoc?: string | null): string {
  const s = useDocs.getState();
  const source = s.groups[fromGroup ?? s.activeGroupId]!;
  const id = newGroupId();
  const docId = withDoc === undefined ? source.activeId : withDoc;
  useDocs.setState((st) =>
    derive({
      ...st,
      layout: splitGroup(st.layout, source.id, id, side, `s-${id}`),
      groups: { ...st.groups, [id]: { id, tabs: docId ? [docId] : [], activeId: docId } },
      activeGroupId: id,
    }),
  );
  registry.setFocusedGroup(id);
  return id;
}

/** Open a file in the group to the right of the active one, creating that
 *  group if there is none ("Open to the Side"). */
export async function openToSide(path: string): Promise<string | null> {
  const s = useDocs.getState();
  const ids = groupIds(s.layout);
  const right = ids[ids.indexOf(s.activeGroupId) + 1];
  const groupId = right ?? splitEditor("right", s.activeGroupId, null);
  return openFile(path, { groupId });
}

/** Close every tab in a group, then the group itself (unless it is the
 *  last one). Returns false if the user cancelled. */
export async function closeGroup(groupId: string): Promise<boolean> {
  const group = useDocs.getState().groups[groupId];
  if (!group) return true;
  if (!(await closeMany([...group.tabs], groupId))) return false;
  removeEmptyGroup(groupId, true);
  return true;
}

/** Drop a group with no tabs, unless it is the only group. */
function removeEmptyGroup(groupId: string, force = false): void {
  const s = useDocs.getState();
  const group = s.groups[groupId];
  if (!group || group.tabs.length > 0) return;
  if (!force && !getSetting("workbench.closeEmptyGroups")) return;
  const layout = removeGroup(s.layout, groupId);
  if (!layout) return; // last group stays
  const groups = { ...s.groups };
  delete groups[groupId];
  const ids = groupIds(layout);
  const activeGroupId = s.activeGroupId === groupId ? (adjacentGroup(s.layout, groupId, -1) ?? ids[0]!) : s.activeGroupId;
  useDocs.setState(derive({ ...s, layout, groups, activeGroupId: groups[activeGroupId] ? activeGroupId : ids[0]! }));
  registry.setFocusedGroup(useDocs.getState().activeGroupId);
}

/** The group a tab command acts on: the given one, or the active group. */
function groupFor(id: string, groupId?: string): string | undefined {
  const s = useDocs.getState();
  if (groupId && s.groups[groupId]?.tabs.includes(id)) return groupId;
  if (s.groups[s.activeGroupId]?.tabs.includes(id)) return s.activeGroupId;
  return groupsOf(id)[0];
}

/** Close a tab. If it is the document's last tab and the document has
 *  unsaved changes, ask first. Returns false if the user cancelled. */
export async function closeDoc(id: string, opts: { force?: boolean; groupId?: string } = {}): Promise<boolean> {
  const doc = getDoc(id);
  if (!doc) return true;
  const g = groupFor(id, opts.groupId);
  if (!g) return true;
  const otherTabs = groupsOf(id).filter((x) => x !== g);
  if (otherTabs.length > 0) {
    removeTab(g, id);
    registry.removeInstance(id, g);
    removeEmptyGroup(g);
    return true;
  }
  if (doc.dirty && !opts.force) {
    activateDoc(id, g);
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
  removeEmptyGroup(g);
  return true;
}

function removeTab(groupId: string, id: string): void {
  useDocs.setState((s) => {
    const group = s.groups[groupId];
    if (!group) return s;
    const idx = group.tabs.indexOf(id);
    const tabs = group.tabs.filter((x) => x !== id);
    const activeId = group.activeId === id ? (tabs[Math.min(idx, tabs.length - 1)] ?? null) : group.activeId;
    return derive({ ...s, groups: { ...s.groups, [groupId]: { ...group, tabs, activeId } } });
  });
}

/** Remove a document and all its tabs without prompting. */
function removeDoc(id: string): void {
  const doc = getDoc(id);
  if (doc?.status === "viewer") viewerHooks.close?.(id);
  dropDocTimers(id);
  for (const g of groupsOf(id)) removeTab(g, id);
  registry.remove(id);
  void ipc.deleteRecovery(id).catch(() => {});
  useDocs.setState((s) => {
    const docs = { ...s.docs };
    delete docs[id];
    const closed = doc?.path ? [...s.closed.filter((c) => c.path !== doc.path), { path: doc.path }].slice(-MAX_CLOSED) : s.closed;
    return { docs, closed };
  });
}

export async function closeMany(ids: string[], groupId?: string): Promise<boolean> {
  for (const id of ids) {
    if (!(await closeDoc(id, { groupId }))) return false;
  }
  return true;
}

function tabsOf(groupId?: string): { g: string; tabs: string[] } {
  const s = useDocs.getState();
  const g = targetGroup(groupId);
  return { g, tabs: s.groups[g]?.tabs ?? [] };
}

/** Close every tab in every group. */
export async function closeAll(): Promise<boolean> {
  const s = useDocs.getState();
  for (const g of groupIds(s.layout)) {
    const tabs = useDocs.getState().groups[g]?.tabs ?? [];
    if (!(await closeMany([...tabs], g))) return false;
  }
  return true;
}

export function closeAllInGroup(groupId?: string) {
  const { g, tabs } = tabsOf(groupId);
  return closeMany([...tabs], g);
}

export function closeOthers(id: string, groupId?: string) {
  const { g, tabs } = tabsOf(groupFor(id, groupId));
  const { docs } = useDocs.getState();
  return closeMany(tabs.filter((x) => x !== id && !docs[x]?.pinned), g);
}

export function closeToRight(id: string, groupId?: string) {
  const { g, tabs } = tabsOf(groupFor(id, groupId));
  const { docs } = useDocs.getState();
  return closeMany(tabs.slice(tabs.indexOf(id) + 1).filter((x) => !docs[x]?.pinned), g);
}

export function closeSaved(groupId?: string) {
  const { g, tabs } = tabsOf(groupId);
  const { docs } = useDocs.getState();
  return closeMany(tabs.filter((x) => !docs[x]?.dirty && !docs[x]?.pinned), g);
}

export async function reopenClosed(): Promise<void> {
  const { closed } = useDocs.getState();
  const last = closed[closed.length - 1];
  if (!last) return;
  useDocs.setState({ closed: closed.slice(0, -1) });
  await openFile(last.path);
}

/** Move a tab within its group or to another group. */
export function moveTab(id: string, toIndex: number, fromGroup?: string, toGroup?: string): void {
  const from = groupFor(id, fromGroup);
  if (!from) return;
  const to = toGroup ?? from;
  if (from === to) {
    useDocs.setState((s) => {
      const group = s.groups[from]!;
      const tabs = group.tabs.filter((x) => x !== id);
      tabs.splice(Math.max(0, Math.min(tabs.length, toIndex)), 0, id);
      return derive({ ...s, groups: { ...s.groups, [from]: { ...group, tabs } } });
    });
    return;
  }
  const alreadyThere = useDocs.getState().groups[to]?.tabs.includes(id);
  if (!alreadyThere) registry.moveInstance(id, from, to);
  else registry.removeInstance(id, from);
  removeTab(from, id);
  if (alreadyThere) moveTab(id, toIndex, to, to);
  else addTab(to, id, true, toIndex);
  activateDoc(id, to);
  registry.setFocusedGroup(to);
  removeEmptyGroup(from);
}

/** Move (or copy) the active editor to the group on one side, creating
 *  that group if needed. */
export function moveEditorToSide(side: SplitSide, copy: boolean): void {
  const s = useDocs.getState();
  const id = s.activeId;
  if (!id) return;
  const from = s.activeGroupId;
  const delta = side === "left" || side === "up" ? -1 : 1;
  const ids = groupIds(s.layout);
  const neighbour = ids[ids.indexOf(from) + delta];
  if (neighbour) {
    if (copy) {
      addTab(neighbour, id, true);
      activateDoc(id, neighbour);
      registry.setFocusedGroup(neighbour);
    } else moveTab(id, Number.MAX_SAFE_INTEGER, from, neighbour);
    return;
  }
  const target = splitEditor(side, from);
  if (!copy) {
    // splitEditor showed the doc in the new group; drop it from the old one.
    removeTab(from, id);
    registry.removeInstance(id, from);
    removeEmptyGroup(from);
    focusGroup(target);
  }
}

/** Re-read a document from disk, discarding unsaved changes. */
export async function reloadDoc(id: string, opts: { quiet?: boolean; encoding?: TextEncoding } = {}): Promise<void> {
  const doc = getDoc(id);
  if (!doc?.path) return;
  try {
    const file = await ipc.readTextFile(doc.path, opts.encoding, editorLimit());
    const current = getDoc(id);
    if (!current) return;
    const next = { ...metaFromFile(current, file), dirty: false };
    if (registry.has(id)) resetBuffer(id, file.content, { markSaved: true });
    else createBuffer(id, groupsOf(id)[0] ?? useDocs.getState().activeGroupId, file.content, next);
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
    const groups = { ...s.groups };
    for (const g of Object.values(groups)) {
      if (!g.tabs.includes(id)) continue;
      const tabs = g.tabs.filter((x) => x !== id);
      // Pinned tabs stay together at the start.
      const pinnedCount = tabs.filter((x) => s.docs[x]?.pinned).length;
      tabs.splice(pinnedCount, 0, id);
      groups[g.id] = { ...g, tabs };
    }
    return derive({ ...s, groups, docs: { ...s.docs, [id]: { ...doc, pinned } } });
  });
}

export function cycleTab(delta: 1 | -1): void {
  const s = useDocs.getState();
  const group = s.groups[s.activeGroupId];
  if (!group || group.tabs.length < 2 || !group.activeId) return;
  const i = group.tabs.indexOf(group.activeId);
  activateDoc(group.tabs[(i + delta + group.tabs.length) % group.tabs.length]!, group.id);
}

/** Activate the tab at a position in the active group (Alt+1..9). */
export function activateTabAt(index: number): void {
  const group = useDocs.getState().groups[useDocs.getState().activeGroupId];
  const id = index < 0 ? group?.tabs[group.tabs.length - 1] : group?.tabs[index];
  if (id && group) activateDoc(id, group.id);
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
