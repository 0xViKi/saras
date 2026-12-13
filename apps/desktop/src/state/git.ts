/**
 * Source control state for the open folder: the repository it belongs to,
 * its status, and the actions the Source Control view runs. Git itself runs
 * natively; this module only calls the `git_*` commands and keeps their
 * results.
 */
import { create } from "zustand";
import type { GitChange, GitCommit, GitCommitFile, GitInfo, GitRemoteOp, GitRepoInfo, GitStatus } from "@saras/shared-types";
import { languageForPath, openDiff, openFile } from "../documents";
import { ipc } from "../ipc/client";
import { AppError } from "../ipc/errors";
import { join, relative } from "../lib/paths";
import { platform } from "../lib/platform";
import { debounce } from "../lib/timing";
import { getSetting, useSettings } from "../settings/store";
import { ask, reportError, toast } from "./ui";
import { useWorkspace } from "./workspace";

export type GitPhase =
  /** No folder open, or Git is turned off. */
  | "off"
  | "loading"
  /** Git is not installed (or git.path is wrong). */
  | "noGit"
  /** The folder is not inside a work tree. */
  | "noRepo"
  /** The repository's own config runs programs; waiting for the user. */
  | "untrusted"
  | "ready"
  | "error";

export interface GitState {
  phase: GitPhase;
  info: GitInfo | null;
  repo: GitRepoInfo | null;
  status: GitStatus | null;
  error: string | null;
  /** Label of the action in progress, e.g. "Committing". */
  busy: string | null;
  /** The running fetch/pull/push, which can be cancelled. */
  remote: { op: GitRemoteOp; id: number } | null;
  message: string;
  amend: boolean;
  /** Bumped after every status refresh, for views keyed on it. */
  version: number;
}

const INITIAL: GitState = {
  phase: "off",
  info: null,
  repo: null,
  status: null,
  error: null,
  busy: null,
  remote: null,
  message: "",
  amend: false,
  version: 0,
};

export const useGit = create<GitState>(() => INITIAL);
const set = useGit.setState;
const get = useGit.getState;

/** Changes keyed by absolute path, for explorer and tab decorations. */
let byPath = new Map<string, GitChange>();

function key(path: string): string {
  const p = path.replace(/\\/g, "/");
  return platform() === "windows" ? p.toLowerCase() : p;
}

export function absPath(rel: string): string {
  const root = get().repo?.root ?? "";
  const sep = root.includes("\\") ? "\\" : "/";
  return join(root, rel.split("/").join(sep));
}

/** The repository-relative path of an absolute path, or null if outside. */
export function repoPath(abs: string): string | null {
  const root = get().repo?.root;
  if (!root) return null;
  const rel = relative(root, abs);
  return rel === null || rel === "" ? null : rel.replace(/\\/g, "/");
}

export function changeFor(abs: string): GitChange | undefined {
  return byPath.get(key(abs));
}

/** Whether a folder contains any change (for explorer folder colouring). */
export function folderHasChanges(abs: string): boolean {
  const k = key(abs).replace(/\/?$/, "/");
  for (const p of byPath.keys()) if (p.startsWith(k)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Opening and refreshing

let openSeq = 0;

export async function openRepoFor(root: string | null): Promise<void> {
  const seq = ++openSeq;
  const prev = get().repo;
  if (prev) void ipc.gitClose(prev.root).catch(() => {});
  byPath = new Map();
  if (!root || !getSetting("git.enabled")) {
    set({ ...INITIAL, message: "" });
    return;
  }
  set({ ...INITIAL, phase: "loading" });
  try {
    const custom = getSetting("git.path") || undefined;
    const info = await ipc.gitLocate(custom);
    if (seq !== openSeq) return;
    const repo = await ipc.gitOpen(root, custom);
    if (seq !== openSeq) return;
    if (!repo) {
      set({ phase: "noRepo", info });
      return;
    }
    set({ info, repo, phase: repo.trusted ? "ready" : "untrusted" });
    if (repo.trusted) await refreshNow();
  } catch (err) {
    if (seq !== openSeq) return;
    const e = AppError.from(err);
    set({ phase: e.kind === "unavailable" ? "noGit" : "error", error: e.message });
  }
}

export async function trustRepo(): Promise<void> {
  const repo = get().repo;
  if (!repo) return;
  try {
    await ipc.gitTrust(repo.root);
    set({ repo: { ...repo, trusted: true }, phase: "ready" });
    await refreshNow();
  } catch (err) {
    reportError("Could not trust the repository", err);
  }
}

let refreshing: Promise<void> | null = null;
let again = false;

export async function refreshNow(): Promise<void> {
  if (refreshing) {
    again = true;
    return refreshing;
  }
  refreshing = (async () => {
    do {
      again = false;
      const repo = get().repo;
      if (!repo || get().phase !== "ready") break;
      try {
        const status = await ipc.gitStatus(repo.root);
        if (get().repo !== repo) break;
        const map = new Map<string, GitChange>();
        for (const c of status.changes) map.set(key(absPath(c.path)), c);
        byPath = map;
        set((s) => ({ status, error: null, version: s.version + 1 }));
      } catch (err) {
        set({ error: AppError.from(err).message });
      }
    } while (again);
  })();
  try {
    await refreshing;
  } finally {
    refreshing = null;
  }
}

export const refreshSoon = debounce(() => void refreshNow(), 250);

/** File-system changes from the workspace watcher. */
export function onGitFsChanges(paths: string[], rescan: boolean): void {
  const repo = get().repo;
  if (!repo || get().phase !== "ready") return;
  if (rescan || paths.length > 0) refreshSoon();
}

// ---------------------------------------------------------------------------
// Grouping for the view

export type ChangeGroup = "conflicts" | "staged" | "changes" | "untracked";

export interface ChangeItem {
  change: GitChange;
  group: ChangeGroup;
}

export function groupChanges(status: GitStatus | null): Record<ChangeGroup, GitChange[]> {
  const out: Record<ChangeGroup, GitChange[]> = { conflicts: [], staged: [], changes: [], untracked: [] };
  for (const c of status?.changes ?? []) {
    if (c.conflict) out.conflicts.push(c);
    else if (c.index === "untracked") out.untracked.push(c);
    else {
      if (c.index !== "unmodified") out.staged.push(c);
      if (c.worktree !== "unmodified") out.changes.push(c);
    }
  }
  const byName = (a: GitChange, b: GitChange) => a.path.localeCompare(b.path);
  for (const k of Object.keys(out) as ChangeGroup[]) out[k].sort(byName);
  return out;
}

/** One-letter badge for a state, as git and most editors show it. */
export function stateLetter(c: GitChange, group: ChangeGroup): string {
  if (c.conflict) return "!";
  const s = group === "staged" ? c.index : group === "untracked" ? "untracked" : c.worktree;
  switch (s) {
    case "added":
      return "A";
    case "deleted":
      return "D";
    case "renamed":
      return "R";
    case "copied":
      return "C";
    case "typeChanged":
      return "T";
    case "untracked":
      return "U";
    default:
      return "M";
  }
}

/** Decoration class for a path in the explorer or a tab. */
export function decorationFor(c: GitChange | undefined): "added" | "modified" | "deleted" | "untracked" | "conflict" | null {
  if (!c) return null;
  if (c.conflict) return "conflict";
  if (c.index === "untracked") return "untracked";
  if (c.worktree === "deleted" || (c.index === "deleted" && c.worktree === "unmodified")) return "deleted";
  if (c.index === "added" && c.worktree === "unmodified") return "added";
  return "modified";
}

// ---------------------------------------------------------------------------
// Actions

async function run<T>(label: string, fn: (root: string) => Promise<T>, failMsg: string): Promise<T | undefined> {
  const repo = get().repo;
  if (!repo || get().phase !== "ready") return undefined;
  set({ busy: label });
  try {
    return await fn(repo.root);
  } catch (err) {
    reportError(failMsg, err);
    return undefined;
  } finally {
    set({ busy: null });
    await refreshNow();
  }
}

export const stage = (paths: string[]) => run("Staging", (r) => ipc.gitStage(r, paths), "Could not stage");
export const unstage = (paths: string[]) => run("Unstaging", (r) => ipc.gitUnstage(r, paths), "Could not unstage");

/** Throw away working-tree changes, after asking. */
export async function discard(changes: GitChange[]): Promise<void> {
  if (changes.length === 0) return;
  const untracked = changes.filter((c) => c.index === "untracked").map((c) => c.path);
  const tracked = changes.filter((c) => c.index !== "untracked").map((c) => c.path);
  const what = changes.length === 1 ? changes[0]!.path : `${changes.length} files`;
  const detail = [
    tracked.length ? `Changes to ${tracked.length === 1 ? "this file" : `${tracked.length} tracked files`} that are not staged will be lost.` : "",
    untracked.length ? `${untracked.length === 1 ? "The untracked file" : `${untracked.length} untracked files`} will be moved to the trash.` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const choice = await ask({
    title: `Discard changes in ${what}?`,
    message: detail,
    buttons: [
      { value: "discard", label: "Discard", variant: "danger" },
      { value: "cancel", label: "Cancel", variant: "ghost" },
    ],
    cancelValue: "cancel",
  });
  if (choice !== "discard") return;
  await run("Discarding", (r) => ipc.gitDiscard(r, tracked, untracked), "Could not discard changes");
}

export function setMessage(message: string): void {
  set({ message });
}

export async function setAmend(amend: boolean): Promise<void> {
  const repo = get().repo;
  set({ amend });
  if (amend && repo && !get().message.trim()) {
    try {
      set({ message: await ipc.gitHeadMessage(repo.root) });
    } catch {
      // No commit yet: nothing to amend into the box.
    }
  }
}

export async function commit(): Promise<boolean> {
  const { status, message, amend } = get();
  if (!status) return false;
  const groups = groupChanges(status);
  if (!message.trim() && !amend) {
    toast("warning", "Write a commit message first");
    return false;
  }
  if (groups.conflicts.length) {
    toast("warning", "Resolve the conflicts first", groups.conflicts.map((c) => c.path).join("\n"));
    return false;
  }
  if (groups.staged.length === 0 && !amend) {
    const pending = groups.changes.length + groups.untracked.length;
    if (pending === 0) {
      toast("info", "There is nothing to commit");
      return false;
    }
    const choice = await ask({
      title: "Nothing is staged",
      message: `Stage all ${pending} changed file${pending > 1 ? "s" : ""} (including untracked files) and commit them?`,
      buttons: [
        { value: "all", label: "Stage All and Commit" },
        { value: "cancel", label: "Cancel", variant: "ghost" },
      ],
      cancelValue: "cancel",
    });
    if (choice !== "all") return false;
    const staged = await run("Staging", (r) => ipc.gitStage(r, []).then(() => true), "Could not stage");
    if (!staged) return false;
  }
  const result = await run(
    "Committing",
    (r) => ipc.gitCommit(r, message, amend, getSetting("git.signoff")),
    "Commit failed",
  );
  if (!result) return false;
  set({ message: "", amend: false });
  toast("success", `Committed ${result.shortHash}`, result.subject);
  return true;
}

let remoteSeq = 0;

const REMOTE_LABEL: Record<GitRemoteOp, string> = { fetch: "Fetching", pull: "Pulling", push: "Pushing" };

export async function remoteOp(op: GitRemoteOp): Promise<void> {
  const { repo, status, remote } = get();
  if (!repo || !status || remote) return;
  let setUpstream: string | null = null;
  if (op === "push" && !status.upstream) {
    if (!status.branch) {
      toast("warning", "HEAD is detached", "Check out a branch before pushing.");
      return;
    }
    const remotes = await ipc.gitRemotes(repo.root).catch(() => [] as string[]);
    if (remotes.length === 0) {
      toast("warning", "This repository has no remote to push to", "Add one with git remote add in a terminal.");
      return;
    }
    const buttons = remotes.slice(0, 4).map((r) => ({ value: r, label: r }));
    const choice = await ask({
      title: `Publish ${status.branch}?`,
      message: `The branch has no upstream. Push it to a remote and track it there?`,
      buttons: [...buttons, { value: "", label: "Cancel", variant: "ghost" as const }],
      cancelValue: "",
    });
    if (!choice) return;
    setUpstream = choice;
  } else if (op !== "fetch" && getSetting("git.confirmSync")) {
    const target = status.upstream ?? "the upstream branch";
    const choice = await ask({
      title: op === "pull" ? `Pull from ${target}?` : `Push to ${target}?`,
      message: op === "pull" ? "Incoming commits are merged (or rebased, if your Git config says so) into the current branch." : `${status.ahead} commit${status.ahead === 1 ? "" : "s"} will be pushed.`,
      buttons: [
        { value: "ok", label: op === "pull" ? "Pull" : "Push" },
        { value: "cancel", label: "Cancel", variant: "ghost" },
      ],
      cancelValue: "cancel",
    });
    if (choice !== "ok") return;
  }
  const id = ++remoteSeq;
  set({ remote: { op, id }, busy: REMOTE_LABEL[op] });
  try {
    const out = await ipc.gitRemote(repo.root, op, setUpstream, id);
    const verb = op === "fetch" ? "Fetched" : op === "pull" ? "Pulled" : "Pushed";
    toast("success", verb, out.output.split("\n").slice(-6).join("\n") || undefined);
  } catch (err) {
    const e = AppError.from(err);
    if (e.message === "cancelled") toast("info", `${REMOTE_LABEL[op]} cancelled`);
    else reportError(`${REMOTE_LABEL[op].replace(/ing$/, "")} failed`, err);
  } finally {
    set({ remote: null, busy: null });
    await refreshNow();
  }
}

export function cancelRemote(): void {
  const r = get().remote;
  if (r) void ipc.gitCancel(r.id);
}

export async function checkout(name: string, remote: boolean): Promise<void> {
  await run(`Checking out ${name}`, (r) => ipc.gitCheckout(r, name, remote), `Could not check out ${name}`);
}

export async function createBranch(name: string): Promise<void> {
  await run(`Creating ${name}`, (r) => ipc.gitCreateBranch(r, name), `Could not create the branch ${name}`);
}

// ---------------------------------------------------------------------------
// Wiring

let installed = false;

/** Follow the open folder and the Git settings. Call once at start-up. */
export function installGit(): void {
  if (installed) return;
  installed = true;
  let root = useWorkspace.getState().root;
  void openRepoFor(root);
  useWorkspace.subscribe((s) => {
    if (s.root !== root) {
      root = s.root;
      void openRepoFor(root);
    }
  });
  let enabled = getSetting("git.enabled");
  let path = getSetting("git.path");
  useSettings.subscribe(() => {
    const e = getSetting("git.enabled");
    const p = getSetting("git.path");
    if (e !== enabled || p !== path) {
      enabled = e;
      path = p;
      void openRepoFor(useWorkspace.getState().root);
    }
  });
}

export type Decoration = ReturnType<typeof decorationFor>;

/** Git decoration for a file or folder, re-rendering on status changes. */
export function useGitDecoration(path: string | null, isDir = false): { kind: Decoration; letter: string | null } {
  useGit((s) => s.version);
  const enabled = useSettings(() => getSetting("git.decorations"));
  if (!enabled || !path || get().phase !== "ready") return { kind: null, letter: null };
  if (isDir) return { kind: folderHasChanges(path) ? "modified" : null, letter: null };
  const c = changeFor(path);
  const kind = decorationFor(c);
  if (!c || !kind) return { kind: null, letter: null };
  const letter = kind === "conflict" ? "!" : kind === "untracked" ? "U" : kind === "added" ? "A" : kind === "deleted" ? "D" : "M";
  return { kind, letter };
}

// ---------------------------------------------------------------------------
// Opening comparisons

function fileName(rel: string): string {
  return rel.slice(rel.lastIndexOf("/") + 1);
}

/** Show a working-tree or staged change. Conflicts and untracked files
 *  open as files instead. */
export function openChange(change: GitChange, group: ChangeGroup): void {
  const repo = get().repo;
  if (!repo) return;
  const abs = absPath(change.path);
  if (group === "conflicts" || group === "untracked") {
    void openFile(abs);
    return;
  }
  const name = fileName(change.path);
  const languageId = languageForPath(abs);
  const before = change.origPath ?? change.path;
  if (group === "staged") {
    openDiff({
      title: `${name} (Staged)`,
      left: change.index === "added" ? { kind: "empty", label: "(new file)" } : { kind: "git", root: repo.root, rev: "HEAD", path: before, label: `${before} · HEAD` },
      right: change.index === "deleted" ? { kind: "empty", label: "(deleted)" } : { kind: "git", root: repo.root, rev: null, path: change.path, label: `${change.path} · Staged` },
      languageId,
    });
  } else {
    openDiff({
      title: `${name} (Working Tree)`,
      left: { kind: "git", root: repo.root, rev: null, path: change.path, label: `${change.path} · Staged` },
      right: change.worktree === "deleted" ? { kind: "empty", label: "(deleted)" } : { kind: "file", path: abs, label: `${change.path} · Working Tree` },
      languageId,
    });
  }
}

/** Show the active file's unstaged changes. */
export function openFileChanges(abs: string): boolean {
  const c = changeFor(abs);
  if (!c) return false;
  openChange(c, c.index === "untracked" ? "untracked" : c.conflict ? "conflicts" : c.worktree !== "unmodified" ? "changes" : "staged");
  return true;
}

/** Show what a commit changed in one file. */
export function openCommitFile(commit: GitCommit, file: GitCommitFile): void {
  const repo = get().repo;
  if (!repo) return;
  const name = fileName(file.path);
  const parent = commit.parents[0];
  const before = file.origPath ?? file.path;
  openDiff({
    title: `${name} (${commit.shortHash})`,
    left:
      !parent || file.state === "added"
        ? { kind: "empty", label: "(new file)" }
        : { kind: "git", root: repo.root, rev: parent, path: before, label: `${before} · ${parent.slice(0, 7)}` },
    right:
      file.state === "deleted"
        ? { kind: "empty", label: "(deleted)" }
        : { kind: "git", root: repo.root, rev: commit.hash, path: file.path, label: `${file.path} · ${commit.shortHash}` },
    languageId: languageForPath(absPath(file.path)),
  });
}
