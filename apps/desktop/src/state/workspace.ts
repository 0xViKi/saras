import { create } from "zustand";
import type { DirEntry, RecentPath, WorkspaceInfo } from "@saras/shared-types";
import { ipc } from "../ipc/client";
import { isKind } from "../ipc/errors";
import { basename, dirname, isWithin, join, rebase, samePath } from "../lib/paths";
import { ask, reportError, toast } from "./ui";
import { getSetting, loadWorkspaceSettings } from "../settings/store";
import { onPathDeleted, onPathMoved } from "../documents";

export type EditState =
  | { kind: "rename"; path: string }
  | { kind: "newFile" | "newFolder"; parent: string }
  | null;

export interface WorkspaceState {
  root: string | null;
  name: string | null;
  /** Children of each loaded directory. */
  children: Record<string, DirEntry[]>;
  expanded: Record<string, true>;
  loading: Record<string, true>;
  errors: Record<string, string>;
  selected: string | null;
  editing: EditState;
  filter: string;
  recentFolders: RecentPath[];
  recentFiles: RecentPath[];
}

const EMPTY = {
  root: null,
  name: null,
  children: {},
  expanded: {},
  loading: {},
  errors: {},
  selected: null,
  editing: null,
  filter: "",
} satisfies Partial<WorkspaceState>;

export const useWorkspace = create<WorkspaceState>(() => ({ ...EMPTY, recentFolders: [], recentFiles: [] }));

const set = useWorkspace.setState;
const get = useWorkspace.getState;

async function activate(info: WorkspaceInfo, expanded: string[] = []): Promise<void> {
  const prev = get().root;
  if (prev && !samePath(prev, info.root)) void ipc.closeFolder(prev).catch(() => {});
  set({ ...EMPTY, root: info.root, name: info.name, expanded: { [info.root]: true } });
  // Before the explorer and editors render, so they use this folder's settings.
  const rejected = await loadWorkspaceSettings(info.root);
  if (rejected.length) toast("warning", "Some workspace settings were invalid and were ignored", rejected.join(", "));
  await loadDir(info.root);
  // Restore expanded folders, parents first.
  for (const p of [...expanded].sort((a, b) => a.length - b.length)) {
    if (isWithin(info.root, p) && !samePath(info.root, p)) {
      set((s) => ({ expanded: { ...s.expanded, [p]: true } }));
      await loadDir(p);
    }
  }
  void refreshRecents();
}

export async function openFolderDialog(): Promise<void> {
  try {
    const info = await ipc.openFolderDialog();
    if (info) await activate(info);
  } catch (err) {
    reportError("Could not open folder", err);
  }
}

export async function openRecentFolder(path: string, expanded: string[] = []): Promise<boolean> {
  try {
    await activate(await ipc.openRecentFolder(path), expanded);
    return true;
  } catch (err) {
    reportError(`Could not open ${basename(path)}`, err);
    return false;
  }
}

/** Open a folder the native side has already granted (e.g. dropped). */
export async function openGrantedFolder(path: string): Promise<void> {
  await openRecentFolder(path);
}

export function closeFolder(): void {
  const root = get().root;
  if (root) void ipc.closeFolder(root).catch(() => {});
  set({ ...EMPTY });
  void loadWorkspaceSettings(null);
}

export async function refreshRecents(): Promise<void> {
  try {
    const [recentFolders, recentFiles] = await Promise.all([ipc.listRecent("folder", 20), ipc.listRecent("file", 30)]);
    set({ recentFolders, recentFiles });
  } catch (err) {
    console.warn("Could not load recent paths", err);
  }
}

export async function forgetRecent(path: string): Promise<void> {
  await ipc.removeRecent(path).catch((err) => reportError("Could not update recent list", err));
  await refreshRecents();
}

export async function loadDir(path: string): Promise<void> {
  if (get().loading[path]) return;
  set((s) => ({ loading: { ...s.loading, [path]: true } }));
  try {
    const entries = await ipc.listDir(path);
    set((s) => {
      const errors = { ...s.errors };
      delete errors[path];
      return { children: { ...s.children, [path]: entries }, errors };
    });
  } catch (err) {
    set((s) => ({ errors: { ...s.errors, [path]: err instanceof Error ? err.message : String(err) } }));
  } finally {
    set((s) => {
      const loading = { ...s.loading };
      delete loading[path];
      return { loading };
    });
  }
}

export function toggleDir(path: string, open?: boolean): void {
  const isOpen = !!get().expanded[path];
  const next = open ?? !isOpen;
  if (next === isOpen) return;
  set((s) => {
    const expanded = { ...s.expanded };
    if (next) expanded[path] = true;
    else delete expanded[path];
    return { expanded };
  });
  if (next) void loadDir(path);
}

export function collapseAll(): void {
  const root = get().root;
  set({ expanded: root ? { [root]: true } : {} });
}

export function select(path: string | null): void {
  set({ selected: path });
}

export function setEditing(editing: EditState): void {
  if (editing && editing.kind !== "rename") toggleDir(editing.parent, true);
  set({ editing });
}

/** Re-list the directories affected by a batch of changed paths. */
export function handleTreeChanges(paths: string[], rescan: boolean): void {
  const { children, root } = get();
  if (!root) return;
  const dirs = rescan ? Object.keys(children) : [...new Set(paths.map(dirname))].filter((d) => d in children);
  for (const d of dirs) void loadDir(d);
}

export function refreshAll(): void {
  for (const d of Object.keys(get().children)) void loadDir(d);
}

/** Directory a "new file" action should target, based on the selection. */
export function targetDirectory(): string | null {
  const { selected, root, children } = get();
  if (!selected) return root;
  for (const [dir, entries] of Object.entries(children)) {
    const entry = entries.find((e) => e.path === selected);
    if (entry) return entry.kind === "directory" ? entry.path : dir;
  }
  return root;
}

export async function createEntry(parent: string, name: string, kind: "file" | "folder"): Promise<string | null> {
  const trimmed = name.trim();
  if (!trimmed) return null;
  // "a/b/c.txt" creates intermediate folders, like other editors.
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  let dir = parent;
  try {
    for (const part of parts.slice(0, -1)) {
      const next = join(dir, part);
      if (!get().children[dir]?.some((e) => e.name === part)) {
        await ipc.createDir(next).catch((err: unknown) => {
          if (!isKind(err, "alreadyExists")) throw err;
        });
      }
      dir = next;
    }
    const target = join(dir, parts[parts.length - 1]!);
    const created = kind === "file" ? await ipc.createFile(target) : await ipc.createDir(target);
    await loadDir(parent);
    if (dir !== parent) {
      toggleDir(dir, true);
      await loadDir(dir);
    }
    set({ selected: created });
    return created;
  } catch (err) {
    reportError(`Could not create ${trimmed}`, err);
    return null;
  }
}

export async function renameEntry(path: string, newName: string): Promise<void> {
  const name = newName.trim();
  if (!name || name === basename(path)) return;
  const to = join(dirname(path), name);
  try {
    const result = await ipc.renamePath(path, to);
    remapTree(path, result);
    onPathMoved(path, result);
    await loadDir(dirname(path));
    set({ selected: result });
  } catch (err) {
    reportError(`Could not rename ${basename(path)}`, err);
  }
}

export async function moveEntry(path: string, toDir: string): Promise<void> {
  if (samePath(dirname(path), toDir) || isWithin(path, toDir)) return;
  const to = join(toDir, basename(path));
  try {
    const result = await ipc.renamePath(path, to);
    remapTree(path, result);
    onPathMoved(path, result);
    await Promise.all([loadDir(dirname(path)), loadDir(toDir)]);
    toggleDir(toDir, true);
    set({ selected: result });
  } catch (err) {
    reportError(`Could not move ${basename(path)}`, err);
  }
}

/** Keep expansion state when a folder is renamed or moved. */
function remapTree(from: string, to: string): void {
  set((s) => {
    const expanded: Record<string, true> = {};
    for (const p of Object.keys(s.expanded)) expanded[rebase(p, from, to) ?? p] = true;
    const children: Record<string, DirEntry[]> = {};
    for (const [p, v] of Object.entries(s.children)) if (rebase(p, from, from) === null) children[p] = v;
    return { expanded, children };
  });
}

export async function deleteEntry(path: string): Promise<void> {
  const toTrash = getSetting("files.deleteToTrash");
  if (getSetting("files.confirmDelete")) {
    const choice = await ask({
      title: toTrash ? "Move to trash" : "Delete permanently",
      message: `Are you sure you want to ${toTrash ? "move" : "permanently delete"} '${basename(path)}'${toTrash ? " to the trash" : ""}?`,
      detail: toTrash ? "You can restore it from the system trash." : "This cannot be undone.",
      buttons: [
        { value: "delete", label: toTrash ? "Move to Trash" : "Delete", variant: "danger" },
        { value: "cancel", label: "Cancel", variant: "ghost" },
      ],
      cancelValue: "cancel",
    });
    if (choice !== "delete") return;
  }
  try {
    await ipc.deletePath(path, toTrash);
    onPathDeleted(path);
    await loadDir(dirname(path));
    if (get().selected === path) set({ selected: null });
  } catch (err) {
    reportError(`Could not delete ${basename(path)}`, err);
    if (toTrash) toast("info", "Tip: turn off 'Delete to trash' in Settings if the system has no trash.");
  }
}

export function setFilter(filter: string): void {
  set({ filter });
}

export function expandedList(): string[] {
  return Object.keys(get().expanded);
}

export function showHidden(): boolean {
  return getSetting("explorer.showHidden");
}
