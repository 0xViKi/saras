import type { GitChange, GitCommit, GitCommitFile } from "@saras/shared-types";
import { Button, EmptyState, IconButton } from "@saras/ui";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  CloudDownload,
  FileText,
  GitBranch,
  GitCommitHorizontal,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  ShieldAlert,
  Square,
  Undo2,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { openFile } from "../../documents";
import { shortcutFor } from "../../commands/keyboard";
import { runCommand } from "../../commands/registry";
import { ipc } from "../../ipc/client";
import { FileIcon } from "../../lib/fileIcons";
import {
  absPath,
  cancelRemote,
  commit,
  discard,
  groupChanges,
  openChange,
  openCommitFile,
  refreshNow,
  remoteOp,
  setAmend,
  setMessage,
  stage,
  stateLetter,
  trustRepo,
  unstage,
  useGit,
  type ChangeGroup,
} from "../../state/git";
import { reportError } from "../../state/ui";

const GROUP_TITLES: Record<ChangeGroup, string> = {
  conflicts: "Merge Conflicts",
  staged: "Staged Changes",
  changes: "Changes",
  untracked: "Untracked",
};

const OPERATION_TEXT = {
  merge: "A merge is in progress.",
  rebase: "A rebase is in progress.",
  cherryPick: "A cherry-pick is in progress.",
  revert: "A revert is in progress.",
  bisect: "A bisect is in progress.",
} as const;

export function ScmView() {
  const phase = useGit((s) => s.phase);
  return (
    <section className="scm" aria-label="Source Control" data-focus-zone="scm">
      <header className="sidebar__header">
        <span className="sidebar__title">Source Control</span>
        {phase === "ready" && <ScmActions />}
      </header>
      <ScmBody />
    </section>
  );
}

function ScmActions() {
  const busy = useGit((s) => s.busy);
  const remote = useGit((s) => s.remote);
  return (
    <div className="sidebar__actions">
      {busy && <Loader2 size={14} className="spin scm__busy" aria-label={busy} />}
      {remote ? (
        <IconButton size="sm" label={`Cancel ${busy ?? ""}`.trim()} onClick={cancelRemote}>
          <Square size={13} />
        </IconButton>
      ) : (
        <IconButton size="sm" label="Fetch" onClick={() => void remoteOp("fetch")}>
          <CloudDownload size={15} />
        </IconButton>
      )}
      <IconButton size="sm" label={`Commit (${shortcutFor("git.commit") ?? "Ctrl+Enter"})`} onClick={() => void commit()}>
        <Check size={15} />
      </IconButton>
      <IconButton size="sm" label="Refresh" onClick={() => void refreshNow()}>
        <RefreshCw size={14} />
      </IconButton>
    </div>
  );
}

function ScmBody() {
  const phase = useGit((s) => s.phase);
  const error = useGit((s) => s.error);
  const info = useGit((s) => s.info);
  const repo = useGit((s) => s.repo);

  switch (phase) {
    case "off":
      return (
        <EmptyState icon={<GitBranch size={26} strokeWidth={1.4} />} title="No folder open">
          Open a folder inside a Git repository to see its changes. Git can be turned off in Settings › Source Control.
        </EmptyState>
      );
    case "loading":
      return (
        <div className="scm__loading">
          <Loader2 size={16} className="spin" /> Looking for a Git repository…
        </div>
      );
    case "noGit":
      return (
        <EmptyState icon={<GitBranch size={26} strokeWidth={1.4} />} title="Git is not available">
          <p>{error}</p>
          <Button variant="secondary" onClick={() => runCommand("workbench.openSettings")}>
            Open Settings
          </Button>
        </EmptyState>
      );
    case "noRepo":
      return (
        <EmptyState icon={<GitBranch size={26} strokeWidth={1.4} />} title="Not a Git repository">
          This folder is not inside a Git work tree. Git {info?.version} was found; to create a repository, run <code>git init</code> in a terminal.
        </EmptyState>
      );
    case "error":
      return (
        <EmptyState icon={<GitBranch size={26} strokeWidth={1.4} />} title="Git reported a problem">
          <p className="scm__error-text">{error}</p>
        </EmptyState>
      );
    case "untrusted":
      return (
        <div className="scm__trust" role="alert">
          <ShieldAlert size={22} />
          <div className="scm__trust-title">This repository's settings run programs</div>
          <p>
            Its Git configuration (<code>{repo?.gitDir}</code>) sets options that make Git start other programs, which could run code from this
            folder. Saras has not run any Git command here.
          </p>
          <ul className="scm__trust-keys">
            {repo?.riskyConfig.map((k) => (
              <li key={k}>
                <code>{k}</code>
              </li>
            ))}
          </ul>
          <p>Enable Git only if you trust where this repository came from. The choice is remembered.</p>
          <Button variant="primary" onClick={() => void trustRepo()}>
            Trust and Enable Git
          </Button>
        </div>
      );
    case "ready":
      return <ScmReady />;
  }
}

function ScmReady() {
  const status = useGit((s) => s.status);
  const error = useGit((s) => s.error);
  const groups = groupChanges(status);
  if (!status) {
    return (
      <div className="scm__loading">
        <Loader2 size={16} className="spin" /> Reading status…
      </div>
    );
  }
  const total = status.changes.length;
  return (
    <div className="scm__body">
      <BranchBar />
      {status.operation && <div className="scm__operation">{OPERATION_TEXT[status.operation]} Finish or abort it in a terminal.</div>}
      {error && (
        <div className="scm__error" role="alert">
          {error}
        </div>
      )}
      <CommitBox />
      <div className="scm__lists">
        {total === 0 && <div className="scm__clean">No changes. The working tree is clean.</div>}
        {(["conflicts", "staged", "changes", "untracked"] as ChangeGroup[]).map((g) =>
          groups[g].length ? <ChangeSection key={g} group={g} changes={groups[g]} /> : null,
        )}
        {status.truncated && <div className="scm__note">Only the first {total.toLocaleString()} changes are listed.</div>}
        <HistorySection />
      </div>
    </div>
  );
}

function BranchBar() {
  const status = useGit((s) => s.status)!;
  const remote = useGit((s) => s.remote);
  const label = status.branch ?? (status.head ? `${status.head.slice(0, 8)} (detached)` : "(no branch)");
  return (
    <div className="scm__branch">
      <button className="scm__branch-name" title="Switch branch" onClick={() => runCommand("git.checkout")}>
        <GitBranch size={14} />
        <span>{label}</span>
      </button>
      {status.upstream ? (
        <span className="scm__upstream" title={`Tracking ${status.upstream}`}>
          {status.upstream}
        </span>
      ) : (
        status.branch && <span className="scm__upstream is-none">not published</span>
      )}
      <span className="scm__spacer" />
      <IconButton size="sm" label={`Pull${status.behind ? ` (${status.behind} incoming)` : ""}`} disabled={!!remote || !status.upstream} onClick={() => void remoteOp("pull")}>
        <ArrowDown size={14} />
        {status.behind > 0 && <span className="scm__count">{status.behind}</span>}
      </IconButton>
      <IconButton
        size="sm"
        label={status.upstream ? `Push${status.ahead ? ` (${status.ahead} outgoing)` : ""}` : "Publish branch"}
        disabled={!!remote || !status.branch}
        onClick={() => void remoteOp("push")}
      >
        <ArrowUp size={14} />
        {status.ahead > 0 && <span className="scm__count">{status.ahead}</span>}
      </IconButton>
    </div>
  );
}

function CommitBox() {
  const message = useGit((s) => s.message);
  const amend = useGit((s) => s.amend);
  const busy = useGit((s) => s.busy);
  const staged = useGit((s) => groupChanges(s.status).staged.length);
  const key = shortcutFor("git.commit") ?? "Ctrl+Enter";
  return (
    <div className="scm__commit">
      <textarea
        className="scm__message"
        aria-label="Commit message"
        placeholder={`Message (${key} to commit)`}
        value={message}
        rows={Math.min(8, Math.max(2, message.split("\n").length))}
        spellCheck
        onChange={(e) => setMessage(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            e.stopPropagation();
            void commit();
          }
        }}
      />
      <div className="scm__commit-row">
        <label className="scm__amend">
          <input type="checkbox" checked={amend} onChange={(e) => void setAmend(e.target.checked)} /> Amend last commit
        </label>
        <Button variant="primary" size="sm" disabled={!!busy} onClick={() => void commit()}>
          <GitCommitHorizontal size={14} /> {amend ? "Amend" : staged ? `Commit ${staged}` : "Commit"}
        </Button>
      </div>
    </div>
  );
}

function ChangeSection({ group, changes }: { group: ChangeGroup; changes: GitChange[] }) {
  const [open, setOpen] = useState(true);
  const paths = changes.map((c) => c.path);
  return (
    <div className="scm__section" data-scm-group={group}>
      <div className="scm__section-head">
        <button className="scm__section-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChevronRight size={13} className={open ? "is-open" : ""} />
          <span>{GROUP_TITLES[group]}</span>
          <span className="scm__badge">{changes.length}</span>
        </button>
        <span className="scm__section-actions">
          {group === "staged" ? (
            <IconButton size="sm" label="Unstage all" onClick={() => void unstage([])}>
              <Minus size={14} />
            </IconButton>
          ) : (
            <>
              {group !== "conflicts" && (
                <IconButton size="sm" label="Discard all" onClick={() => void discard(changes)}>
                  <Undo2 size={14} />
                </IconButton>
              )}
              <IconButton size="sm" label={group === "conflicts" ? "Mark all resolved (stage)" : "Stage all"} onClick={() => void stage(paths)}>
                <Plus size={14} />
              </IconButton>
            </>
          )}
        </span>
      </div>
      {open && (
        <ul className="scm__list" role="list">
          {changes.map((c) => (
            <ChangeRow key={`${group}:${c.path}`} change={c} group={group} />
          ))}
        </ul>
      )}
    </div>
  );
}

function ChangeRow({ change, group }: { change: GitChange; group: ChangeGroup }) {
  const slash = change.path.lastIndexOf("/");
  const name = change.path.slice(slash + 1);
  const dir = slash > 0 ? change.path.slice(0, slash) : "";
  const letter = stateLetter(change, group);
  const deleted = letter === "D";
  return (
    <li
      className="scm__row"
      data-path={change.path}
      title={change.origPath ? `${change.origPath} → ${change.path}` : change.path}
      onClick={() => openChange(change, group)}
    >
      <FileIcon path={change.path} size={14} />
      <span className={`scm__name ${deleted ? "is-deleted" : ""}`}>{name}</span>
      <span className="scm__dir">{dir}</span>
      <span className="scm__row-actions" onClick={(e) => e.stopPropagation()}>
        {!deleted && (
          <IconButton size="sm" label="Open file" onClick={() => void openFile(absPath(change.path))}>
            <FileText size={13} />
          </IconButton>
        )}
        {group !== "staged" && group !== "conflicts" && (
          <IconButton size="sm" label="Discard changes" onClick={() => void discard([change])}>
            <Undo2 size={13} />
          </IconButton>
        )}
        {group === "staged" ? (
          <IconButton size="sm" label="Unstage" onClick={() => void unstage([change.path])}>
            <Minus size={13} />
          </IconButton>
        ) : (
          <IconButton size="sm" label={group === "conflicts" ? "Mark resolved (stage)" : "Stage"} onClick={() => void stage([change.path])}>
            <Plus size={13} />
          </IconButton>
        )}
      </span>
      <span className={`scm__letter scm__letter--${letter}`} aria-label={`status ${letter}`}>
        {letter}
      </span>
    </li>
  );
}

const PAGE = 50;

function HistorySection() {
  const [open, setOpen] = useState(false);
  const [commits, setCommits] = useState<GitCommit[] | null>(null);
  const [more, setMore] = useState(false);
  const head = useGit((s) => s.status?.head ?? null);
  const root = useGit((s) => s.repo?.root ?? null);

  const load = useCallback(
    async (skip: number) => {
      if (!root) return;
      try {
        const page = await ipc.gitLog(root, null, skip, PAGE);
        setCommits((prev) => (skip === 0 ? page : [...(prev ?? []), ...page]));
        setMore(page.length === PAGE);
      } catch (err) {
        reportError("Could not read the history", err);
      }
    },
    [root],
  );

  useEffect(() => {
    if (open) void load(0);
  }, [open, head, load]);

  return (
    <div className="scm__section scm__history">
      <div className="scm__section-head">
        <button className="scm__section-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChevronRight size={13} className={open ? "is-open" : ""} />
          <span>History</span>
        </button>
      </div>
      {open && (
        <ul className="scm__list" role="list">
          {commits === null && <li className="scm__note">Loading…</li>}
          {commits?.length === 0 && <li className="scm__note">No commits yet.</li>}
          {commits?.map((c) => <CommitRow key={c.hash} commit={c} />)}
          {more && (
            <li>
              <button className="scm__more" onClick={() => void load(commits?.length ?? 0)}>
                Load more
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

function CommitRow({ commit }: { commit: GitCommit }) {
  const [files, setFiles] = useState<GitCommitFile[] | null>(null);
  const [open, setOpen] = useState(false);
  const root = useGit((s) => s.repo?.root ?? null);
  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (next && files === null && root) {
      try {
        setFiles(await ipc.gitCommitFiles(root, commit.hash));
      } catch (err) {
        reportError("Could not list the commit's files", err);
      }
    }
  };
  const when = new Date(commit.time * 1000);
  return (
    <li className="scm__commit-item">
      <button
        className="scm__commit-head"
        aria-expanded={open}
        title={`${commit.hash}\n${commit.author} <${commit.email}>\n${when.toLocaleString()}\n\n${commit.subject}`}
        onClick={() => void toggle()}
      >
        <ChevronRight size={12} className={open ? "is-open" : ""} />
        <span className="scm__subject">{commit.subject}</span>
        {commit.refs.length > 0 && <span className="scm__refs">{commit.refs.map((r) => r.replace(/^HEAD -> /, "")).join(", ")}</span>}
      </button>
      <div className="scm__commit-meta">
        <code>{commit.shortHash}</code> {commit.author} · {when.toLocaleDateString()}
      </div>
      {open && (
        <ul className="scm__list scm__commit-files">
          {files === null && <li className="scm__note">Loading…</li>}
          {files?.length === 0 && <li className="scm__note">No file changes (a merge, or an empty commit).</li>}
          {files?.map((f) => {
            const slash = f.path.lastIndexOf("/");
            const letter = f.state === "added" ? "A" : f.state === "deleted" ? "D" : f.state === "renamed" ? "R" : f.state === "copied" ? "C" : "M";
            return (
              <li key={f.path} className="scm__row" title={f.origPath ? `${f.origPath} → ${f.path}` : f.path} onClick={() => openCommitFile(commit, f)}>
                <FileIcon path={f.path} size={14} />
                <span className="scm__name">{f.path.slice(slash + 1)}</span>
                <span className="scm__dir">{slash > 0 ? f.path.slice(0, slash) : ""}</span>
                <span className={`scm__letter scm__letter--${letter}`}>{letter}</span>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}
