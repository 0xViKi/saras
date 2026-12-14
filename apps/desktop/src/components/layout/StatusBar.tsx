import { ENCODING_LABELS, LINE_ENDING_LABELS } from "@saras/shared-types";
import { AlertCircle, AlertTriangle, ArrowDown, ArrowUp, Braces, FolderClosed, GitBranch, Keyboard, Loader2, Play, X } from "lucide-react";
import { docLspState, problemCounts, useLsp } from "../../lsp/manager";
import { useFormatBusy } from "../../format/client";
import { serverMenu, showInstallHelp, showProblems } from "../../lsp/commands";
import type { DocMeta } from "../../documents";
import { remoteOp, useGit } from "../../state/git";
import { setLineEnding, useDocs } from "../../documents";
import { runCommand } from "../../commands/registry";
import { useEditorStatus } from "../../state/editorStatus";
import { useVimMode } from "../../state/keyProfile";
import { openOverlay, useUi } from "../../state/ui";
import { useWorkspace } from "../../state/workspace";
import { useSetting } from "../../settings/store";

function Item({ children, onClick, title }: { children: React.ReactNode; onClick?: () => void; title?: string }) {
  if (!onClick) return <span className="status-bar__item" title={title}>{children}</span>;
  return (
    <button type="button" className="status-bar__item is-button" onClick={onClick} title={title}>
      {children}
    </button>
  );
}

function GitStatusItems() {
  const status = useGit((s) => (s.phase === "ready" ? s.status : null));
  const busy = useGit((s) => s.busy);
  const remote = useGit((s) => s.remote);
  if (!status) return null;
  const branch = status.branch ?? (status.head ? status.head.slice(0, 8) : "(no commits)");
  const sync = status.upstream ? `${status.behind}↓ ${status.ahead}↑` : null;
  return (
    <>
      <Item onClick={() => void runCommand("git.checkout")} title={`Branch ${branch}${status.branch ? "" : " (detached HEAD)"}. Click to switch.`}>
        <GitBranch size={13} /> <span data-git-branch>{branch}</span>
        {status.operation && ` (${status.operation})`}
      </Item>
      {busy ? (
        <Item title={busy}>
          <Loader2 size={13} className="spin" /> {busy}
        </Item>
      ) : (
        sync &&
        !remote && (
          <Item onClick={() => void remoteOp(status.behind > 0 ? "pull" : "push")} title={`${status.behind} incoming, ${status.ahead} outgoing (${status.upstream}). Click to ${status.behind > 0 ? "pull" : "push"}.`}>
            <ArrowDown size={12} />
            {status.behind} <ArrowUp size={12} />
            {status.ahead}
          </Item>
        )
      )}
    </>
  );
}

function FormatBusyItem() {
  const jobs = useFormatBusy((s) => s.visible);
  if (!jobs.length) return null;
  return (
    <Item onClick={() => void runCommand("editor.cancelFormat")} title="Click to cancel">
      <span data-format-busy>
        <Loader2 size={12} className="spin" /> {jobs[jobs.length - 1]!.label}… <X size={11} />
      </span>
    </Item>
  );
}

function ProblemsItem() {
  const problems = useLsp((s) => s.problems);
  const started = useLsp((s) => Object.keys(s.servers).length > 0);
  if (!started) return null;
  const { errors, warnings } = problemCounts(problems);
  return (
    <Item onClick={showProblems} title={`${errors} errors, ${warnings} warnings. Click to show Problems.`}>
      <span className="status-bar__problems" data-problem-counts={`${errors},${warnings}`}>
        <AlertCircle size={12} className="is-error" /> {errors} <AlertTriangle size={12} className="is-warning" /> {warnings}
      </span>
    </Item>
  );
}

function LspItem({ doc }: { doc: DocMeta }) {
  // Re-render when servers, resolution or settings change.
  useLsp((s) => s.servers);
  useLsp((s) => s.resolved);
  useSetting("lsp.enabled");
  useSetting("lsp.servers");
  const state = docLspState(doc);
  if (state.kind === "off" || state.kind === "resolving") return null;
  if (state.kind === "missing") {
    return (
      <Item onClick={() => void showInstallHelp(state.language, state.defs)} title={`No language server for ${state.language} was found. Click for how to install one.`}>
        <span data-lsp-status="missing">
          <Braces size={12} /> No language server
        </span>
      </Item>
    );
  }
  const status = state.info?.status ?? "stopped";
  const progress = state.info ? Object.values(state.info.progress) : [];
  if (status === "stopped") {
    return (
      <Item onClick={() => void serverMenu()} title={`${state.def.name} is installed but not running. Click to start it. Language servers run code from your project.`}>
        <span data-lsp-status="stopped">
          <Play size={12} /> {state.def.name}
        </span>
      </Item>
    );
  }
  return (
    <Item onClick={() => void serverMenu()} title={status === "failed" ? `${state.def.name} failed: ${state.info?.error ?? ""}` : `${state.def.name} (${status}). Click for options.`}>
      <span data-lsp-status={status}>
        {status === "starting" || progress.length ? <Loader2 size={12} className="spin" /> : status === "failed" ? <AlertTriangle size={12} color="var(--ui-warning)" /> : <Braces size={12} />}{" "}
        {progress.length ? `${state.def.name}: ${progress[0]}` : state.def.name}
      </span>
    </Item>
  );
}

export function StatusBar() {
  const root = useWorkspace((s) => s.name);
  const doc = useDocs((s) => (s.activeId ? s.docs[s.activeId] : undefined));
  const dirtyCount = useDocs((s) => Object.values(s.docs).filter((d) => d.dirty).length);
  const chord = useUi((s) => s.chord);
  const vimMode = useVimMode((s) => s.mode);
  const cursor = useEditorStatus();
  const tabSize = useSetting("editor.tabSize");
  const spaces = useSetting("editor.insertSpaces");
  const ready = doc?.status === "ready";

  return (
    <footer className="status-bar">
      <div className="status-bar__group">
        {root && (
          <Item title="Open folder">
            <FolderClosed size={13} /> {root}
          </Item>
        )}
        <GitStatusItems />
        <ProblemsItem />
        <FormatBusyItem />
        {dirtyCount > 0 && <Item title="Documents with unsaved changes">{dirtyCount} unsaved</Item>}
        {vimMode && doc && (
          <span className={`status-bar__item status-bar__vim is-${vimMode.split(" ")[0]!.toLowerCase()}`} title="Vim mode" data-vim-mode={vimMode}>
            -- {vimMode} --
          </span>
        )}
        {chord && (
          <Item title="Waiting for the second key of a chord">
            <Keyboard size={13} /> {chord} …
          </Item>
        )}
      </div>
      {doc && ready && (
        <div className="status-bar__group">
          <Item onClick={() => void runCommand("editor.goToLine")} title="Go to line">
            Ln {cursor.line}, Col {cursor.column}
            {cursor.selected > 0 && ` (${cursor.selected} selected)`}
            {cursor.cursors > 1 && ` · ${cursor.cursors} cursors`}
          </Item>
          <Item title="Indentation (change in Settings)">{spaces ? `Spaces: ${tabSize}` : `Tab Size: ${tabSize}`}</Item>
          <Item onClick={() => openOverlay("encoding")} title="Reopen or save with a different encoding">
            {ENCODING_LABELS[doc.encoding]}
            {doc.hasBom && doc.encoding === "utf8" ? " with BOM" : ""}
          </Item>
          <Item
            onClick={() => setLineEnding(doc.id, doc.lineEnding === "crlf" ? "lf" : "crlf")}
            title={doc.mixedLineEndings ? "Mixed line endings: saving converts them all to this one" : "Click to switch between LF and CRLF"}
          >
            {doc.mixedLineEndings && <AlertTriangle size={12} color="var(--ui-warning)" />}
            {LINE_ENDING_LABELS[doc.lineEnding]}
          </Item>
          <LspItem doc={doc} />
          <Item onClick={() => openOverlay("language")} title="Select language mode">
            {doc.languageId}
          </Item>
        </div>
      )}
    </footer>
  );
}
