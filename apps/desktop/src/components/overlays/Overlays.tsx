import { ENCODING_LABELS, type GitBranch, type TextEncoding } from "@saras/shared-types";
import { diagramTemplates } from "../../diagrams/commands";
import { bookmarkLines, documentSymbols, EditorSelection, languageNames } from "@saras/editor";
import { Bookmark, Clock, FileText, GitBranch as GitBranchIcon, Plus, Shapes, Terminal, Workflow } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Modal, Picker, ToastStack, type PickerItem } from "@saras/ui";
import { openFile, reopenWithEncoding, setDocLanguage, setSaveEncoding, useDocs } from "../../documents";
import { ipc } from "../../ipc/client";
import { registry } from "../../state/docRegistry";
import { shortcutFor } from "../../commands/keyboard";
import { runCommand, useCommands } from "../../commands/registry";
import { FileIcon, FolderIcon } from "../../lib/fileIcons";
import { basename, dirname, join } from "../../lib/paths";
import { closeOverlay, dismissToast, reportError, useUi, type DialogRequest } from "../../state/ui";
import { openRecentFolder, useWorkspace } from "../../state/workspace";
import { useSetting } from "../../settings/store";
import { loadShells, newTerminal, useTerminals } from "../../state/terminal";
import { checkout, createBranch, useGit } from "../../state/git";
import { branchNameProblem } from "../../commands/appCommands";
import { SettingsPanel } from "../settings/SettingsPanel";
import { KeybindingsPanel } from "../settings/KeybindingsPanel";
import { SymbolIcon } from "../outline/SymbolIcon";
import { openLocation, workspaceSymbols, type SymbolHit } from "../../lsp/manager";
import { createDiffView, createReviewView, languageById, loadLanguage, type ReviewViewHandle, type SymbolKind } from "@saras/editor";
import { useAiReview } from "../../ai/apply";
import { addFileToContext } from "../../ai/commands";
import { useFormatPreview } from "../../format/preview";
import { snippetsFor, type Completion } from "@saras/editor";
import { snippetsForLanguage } from "../../tools/snippets";
import { insertSnippetInto } from "../../tools/commands";

export function Overlays() {
  const overlay = useUi((s) => s.overlay);
  const toasts = useUi((s) => s.toasts);
  return (
    <>
      <CommandPalette open={overlay === "palette"} />
      <QuickOpen open={overlay === "quickOpen"} />
      <LanguagePicker open={overlay === "language"} />
      <EncodingPicker open={overlay === "encoding"} />
      <RecentFolderPicker open={overlay === "recentFolders"} />
      <SymbolPicker open={overlay === "symbols"} />
      <BookmarkPicker open={overlay === "bookmarks"} />
      <ShellPicker open={overlay === "shells"} />
      <BranchPicker open={overlay === "branches"} />
      <WorkspaceSymbolPicker open={overlay === "workspaceSymbols"} />
      <FormatPreview />
      <SnippetPicker open={overlay === "snippets"} />
      <QuickOpen open={overlay === "aiFiles"} onPickPath={(p) => void addFileToContext(p)} placeholder="Attach a file to the AI message" />
      <AiReview />
      <DiagramTemplatePicker open={overlay === "diagramTemplates"} />
      <SettingsPanel open={overlay === "settings"} onClose={closeOverlay} />
      <KeybindingsPanel open={overlay === "keybindings"} onClose={closeOverlay} />
      <DialogHost />
      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </>
  );
}

function CommandPalette({ open }: { open: boolean }) {
  const commands = useCommands((s) => s.commands);
  const items = useMemo<(PickerItem & { cmd: string })[]>(
    () =>
      open
        ? Object.values(commands)
            .filter((c) => c.palette !== false && (!c.enabled || c.enabled()))
            .sort((a, b) => a.category.localeCompare(b.category) || a.title.localeCompare(b.title))
            .map((c) => ({ id: c.id, cmd: c.id, label: `${c.category}: ${c.title}`, hint: shortcutFor(c.id), icon: <Terminal size={14} /> }))
        : [],
    [commands, open],
  );
  return (
    <Picker
      open={open}
      onClose={closeOverlay}
      items={items}
      placeholder="Type a command"
      matchText={(i) => i.label}
      onPick={(i) => void runCommand(i.cmd)}
      emptyText="No matching commands"
    />
  );
}

interface FileItem extends PickerItem {
  path: string;
}

function QuickOpen({ open, onPickPath, placeholder }: { open: boolean; onPickPath?: (path: string) => void; placeholder?: string }) {
  const root = useWorkspace((s) => s.root);
  const showHidden = useSetting("explorer.showHidden");
  const recent = useWorkspace((s) => s.recentFiles);
  const openDocs = useDocs((s) => s.docs);
  const [index, setIndex] = useState<{ root: string; files: string[]; truncated: boolean } | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open || !root) return;
    let cancelled = false;
    setLoading(true);
    ipc
      .listWorkspaceFiles(root, showHidden)
      .then((idx) => !cancelled && setIndex({ root, files: idx.files, truncated: idx.truncated }))
      .catch((err) => !cancelled && reportError("Could not list workspace files", err))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [open, root, showHidden]);

  const items = useMemo<FileItem[]>(() => {
    if (!open || !root) return [];
    const sep = root.includes("\\") ? "\\" : "/";
    const recentRel = new Set<string>();
    const out: FileItem[] = [];
    // Open and recent files first, so an empty query is useful.
    for (const d of Object.values(openDocs)) {
      if (d.path?.startsWith(root)) recentRel.add(d.path);
    }
    for (const r of recent) if (r.path.startsWith(root)) recentRel.add(r.path);
    for (const path of recentRel) {
      out.push({ id: `r:${path}`, path, label: basename(path), detail: dirname(path.slice(root.length + 1)), icon: <FileIcon path={path} size={14} />, hint: "recent" });
    }
    if (index && index.root === root) {
      for (const rel of index.files) {
        const path = join(root, rel.split("/").join(sep));
        if (recentRel.has(path)) continue;
        const slash = rel.lastIndexOf("/");
        out.push({ id: rel, path, label: rel.slice(slash + 1), detail: slash > 0 ? rel.slice(0, slash) : "", icon: <FileIcon path={rel} size={14} /> });
      }
    }
    return out;
  }, [open, root, index, recent, openDocs]);

  const status = loading && !index ? "Indexing files…" : index?.truncated ? `Showing the first ${index.files.length.toLocaleString()} files` : undefined;
  return (
    <Picker
      open={open}
      onClose={closeOverlay}
      items={items}
      placeholder={placeholder ?? (root ? `Search files in ${basename(root)} by name` : "Open a folder to search files")}
      status={status && <span><Clock size={11} /> {status}</span>}
      onPick={(i) => (onPickPath ? onPickPath(i.path) : void openFile(i.path))}
      emptyText={loading ? "Indexing…" : "No matching files"}
    />
  );
}

/** Move the focused editor's cursor to a position and reveal it. */
function revealInEditor(pos: number) {
  const view = registry.activeView();
  if (!view) return;
  view.dispatch({ selection: EditorSelection.cursor(pos), scrollIntoView: true });
  view.focus();
}

interface PosItem extends PickerItem {
  pos: number;
}

function SymbolPicker({ open }: { open: boolean }) {
  const activeId = useDocs((s) => s.activeId);
  const items = useMemo<PosItem[]>(() => {
    if (!open || !activeId) return [];
    const state = registry.state(activeId);
    if (!state) return [];
    return documentSymbols(state).map((sym, i) => ({
      id: String(i),
      pos: sym.nameFrom,
      label: sym.name,
      detail: sym.container.join(" › "),
      hint: `${sym.kind} · line ${sym.line}`,
      icon: <SymbolIcon kind={sym.kind} />,
    }));
  }, [open, activeId]);
  return (
    <Picker
      open={open}
      onClose={closeOverlay}
      items={items}
      placeholder="Go to symbol in editor"
      matchText={(i) => i.label}
      onPick={(i) => revealInEditor(i.pos)}
      emptyText={
        items.length === 0
          ? "No symbols found. Symbols come from the syntax tree, which some languages (such as Batch and Fish) do not have."
          : "No matching symbols"
      }
    />
  );
}

function BookmarkPicker({ open }: { open: boolean }) {
  const activeId = useDocs((s) => s.activeId);
  const items = useMemo<PosItem[]>(() => {
    if (!open || !activeId) return [];
    const state = registry.state(activeId);
    if (!state) return [];
    return bookmarkLines(state).map((n) => {
      const line = state.doc.line(n);
      return { id: String(n), pos: line.from, label: line.text.trim().slice(0, 120) || "(empty line)", hint: `line ${n}`, icon: <Bookmark size={14} /> };
    });
  }, [open, activeId]);
  return (
    <Picker
      open={open}
      onClose={closeOverlay}
      items={items}
      placeholder="Go to bookmark"
      onPick={(i) => revealInEditor(i.pos)}
      emptyText={items.length === 0 ? "No bookmarks in this file. Toggle one with Ctrl+Alt+K." : "No matching bookmarks"}
    />
  );
}

type TemplateItem = PickerItem & { run: () => void };

function DiagramTemplatePicker({ open }: { open: boolean }) {
  const items = useMemo<TemplateItem[]>(
    () =>
      diagramTemplates().map((t) => ({
        id: t.id,
        label: t.label,
        detail: t.detail,
        hint: t.kind,
        icon: t.kind === "Whiteboard" ? <Shapes size={14} /> : <Workflow size={14} />,
        run: t.run,
      })),
    [],
  );
  return <Picker open={open} onClose={closeOverlay} items={items} placeholder="Choose a diagram template" matchText={(i) => `${i.label} ${i.hint ?? ""}`} onPick={(i) => (i as TemplateItem).run()} emptyText="No templates match" />;
}

function ShellPicker({ open }: { open: boolean }) {
  const shells = useTerminals((s) => s.shells);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) loadShells().catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [open]);
  const items = useMemo<PickerItem[]>(
    () =>
      (shells ?? []).map((s) => ({
        id: s.id,
        label: s.name,
        detail: [s.path, ...s.args].join(" "),
        hint: s.isDefault ? "default" : undefined,
        icon: <Terminal size={14} />,
      })),
    [shells],
  );
  return (
    <Picker
      open={open}
      onClose={closeOverlay}
      items={items}
      placeholder="Select a shell for the new terminal"
      onPick={(i) => void newTerminal({ shell: i.id })}
      emptyText={error ?? (shells === null ? "Looking for shells…" : "No shells were found on this computer")}
    />
  );
}

type BranchItem = PickerItem & { action: "checkout" | "create"; name: string; remote: boolean };

function BranchPicker({ open }: { open: boolean }) {
  const root = useGit((s) => s.repo?.root ?? null);
  const [branches, setBranches] = useState<GitBranch[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open || !root) return;
    setBranches(null);
    setError(null);
    ipc.gitBranches(root).then(setBranches, (e) => setError(e instanceof Error ? e.message : String(e)));
  }, [open, root]);
  const items = useMemo<BranchItem[]>(
    () =>
      (branches ?? [])
        .slice()
        .sort((a, b) => Number(a.remote) - Number(b.remote) || Number(b.current) - Number(a.current) || b.time - a.time)
        .map((b) => ({
          id: b.fullRef,
          label: b.name,
          detail: `${b.hash} · ${b.subject}`,
          hint: b.current ? "current" : b.remote ? "remote" : undefined,
          icon: <GitBranchIcon size={14} />,
          action: "checkout" as const,
          name: b.name,
          remote: b.remote,
        })),
    [branches],
  );
  const extra = useCallback(
    (q: string): BranchItem[] => {
      const name = q.trim();
      if (!name || branchNameProblem(name) || (branches ?? []).some((b) => !b.remote && b.name === name)) return [];
      return [{ id: `create:${name}`, label: `Create branch ${name}`, icon: <Plus size={14} />, action: "create", name, remote: false }];
    },
    [branches],
  );
  return (
    <Picker
      open={open}
      onClose={closeOverlay}
      items={items}
      extraItems={extra}
      matchText={(i) => i.label}
      placeholder="Switch to a branch, or type a new branch name"
      onPick={(i) => {
        if (i.action === "create") void createBranch(i.name);
        else if (i.hint !== "current") void checkout(i.name, i.remote);
      }}
      emptyText={error ?? (branches === null ? "Reading branches…" : "No branches")}
    />
  );
}

interface SnippetItem extends PickerItem {
  insert: () => void;
}

/** Choose a snippet (yours first, then the language's) to insert. */
function SnippetPicker({ open }: { open: boolean }) {
  const doc = useDocs((s) => (s.activeId ? s.docs[s.activeId] : undefined));
  const items = useMemo<SnippetItem[]>(() => {
    if (!open || !doc || doc.status !== "ready") return [];
    const view = () => registry.activeView();
    const user = snippetsForLanguage(doc.languageId).map((sn) => ({
      id: `u:${sn.id}`,
      label: sn.prefix,
      detail: sn.description,
      hint: sn.language === "*" ? "yours, all languages" : "yours",
      insert: () => {
        const v = view();
        if (v) insertSnippetInto(v, sn.body);
      },
    }));
    const builtin = snippetsFor(doc.languageId).map((c: Completion, i) => ({
      id: `b:${i}:${c.label}`,
      label: c.label,
      detail: c.detail ?? "",
      hint: "built-in",
      insert: () => {
        const v = view();
        if (!v || typeof c.apply !== "function") return;
        const sel = v.state.selection.main;
        c.apply(v, c, sel.from, sel.to);
        v.focus();
      },
    }));
    return [...user, ...builtin];
  }, [open, doc]);
  return (
    <Picker
      open={open}
      onClose={closeOverlay}
      items={items}
      matchText={(i) => `${i.label} ${i.detail ?? ""}`}
      placeholder={doc ? `Insert a ${doc.languageId} snippet` : "Insert a snippet"}
      onPick={(i) => requestAnimationFrame(i.insert)}
      emptyText="No snippets for this language. Create one with “Snippets: Manage Snippets”."
    />
  );
}

/** Before/after diff of a format or minify, to accept or reject. */
/** Review of an AI edit: inline diff with per-change Accept and Reject. */
function AiReview() {
  const request = useAiReview((s) => s.request);
  const host = useRef<HTMLDivElement>(null);
  const handle = useRef<ReviewViewHandle | null>(null);
  const [remaining, setRemaining] = useState(0);
  useEffect(() => {
    if (!request || !host.current) return;
    const parent = host.current;
    let disposed = false;
    void loadLanguage(languageById(request.languageId)).then((language) => {
      if (disposed) return;
      handle.current = createReviewView({ parent, original: request.original, proposed: request.proposed, language, wrap: true, onChange: setRemaining });
      setRemaining(handle.current.remaining());
    });
    return () => {
      disposed = true;
      handle.current?.destroy();
      handle.current = null;
    };
  }, [request]);
  if (!request) return null;
  return (
    <Modal open onClose={() => request.resolve(null)} label={request.title} width="min(1100px, 94vw)" className="format-preview">
      <div className="format-preview__head">
        <div className="dialog__title">{request.title}</div>
        <div className="dialog__message">{request.detail}</div>
      </div>
      <div className="format-preview__labels">
        <span data-ai-review-remaining={remaining}>
          {remaining} change{remaining === 1 ? "" : "s"} to review{remaining ? " (unreviewed changes are applied)" : ""}
        </span>
        <span>
          <Button size="sm" variant="ghost" onClick={() => handle.current?.previous()}>
            Previous
          </Button>
          <Button size="sm" variant="ghost" onClick={() => handle.current?.next()}>
            Next
          </Button>
        </span>
      </div>
      <div className="format-preview__diff" ref={host} data-ai-review />
      <div className="dialog__buttons">
        <Button variant="primary" onClick={() => request.resolve(handle.current?.text() ?? request.proposed)} autoFocus data-ai-review-apply>
          Apply
        </Button>
        <Button variant="ghost" onClick={() => request.resolve(null)} data-ai-review-cancel>
          Reject All
        </Button>
      </div>
    </Modal>
  );
}

function FormatPreview() {
  const request = useFormatPreview((s) => s.request);
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!request || !host.current) return;
    const parent = host.current;
    let handle: ReturnType<typeof createDiffView> | null = null;
    let disposed = false;
    void loadLanguage(languageById(request.languageId)).then((language) => {
      if (disposed) return;
      handle = createDiffView({ parent, original: request.original, modified: request.modified, language, layout: "split", wrap: true, collapse: true });
    });
    return () => {
      disposed = true;
      handle?.destroy();
    };
  }, [request]);
  if (!request) return null;
  return (
    <Modal open onClose={() => request.resolve(false)} label={request.title} width="min(1200px, 94vw)" className="format-preview">
      <div className="format-preview__head">
        <div className="dialog__title">{request.title}</div>
        <div className="dialog__message">{request.detail}</div>
      </div>
      <div className="format-preview__labels">
        <span>Before</span>
        <span>After</span>
      </div>
      <div className="format-preview__diff" ref={host} data-format-preview />
      <div className="dialog__buttons">
        <Button variant="primary" onClick={() => request.resolve(true)} autoFocus>
          Apply
        </Button>
        <Button variant="ghost" onClick={() => request.resolve(false)}>
          Cancel
        </Button>
      </div>
    </Modal>
  );
}

/** LSP SymbolKind numbers -> outline icon kinds. */
const LSP_SYMBOL_KINDS: Record<number, SymbolKind> = {
  2: "module",
  3: "module",
  4: "module",
  5: "class",
  6: "method",
  7: "property",
  8: "property",
  9: "method",
  10: "enum",
  11: "interface",
  12: "function",
  13: "variable",
  14: "constant",
  22: "constant",
  23: "class",
  26: "type",
};

interface WorkspaceSymbolItem extends PickerItem {
  hit: SymbolHit;
}

function WorkspaceSymbolPicker({ open }: { open: boolean }) {
  const root = useWorkspace((s) => s.root);
  const [items, setItems] = useState<WorkspaceSymbolItem[]>([]);
  const [status, setStatus] = useState<string>("Type to search symbols");
  const seq = useMemo(() => ({ n: 0, timer: 0 as ReturnType<typeof setTimeout> | 0 }), []);
  const onQuery = useCallback(
    (q: string) => {
      const n = ++seq.n;
      if (seq.timer) clearTimeout(seq.timer);
      if (!q.trim()) {
        setItems([]);
        setStatus("Type to search symbols");
        return;
      }
      setStatus("Searching…");
      seq.timer = setTimeout(() => {
        void workspaceSymbols(q.trim()).then(({ hits, servers }) => {
          if (n !== seq.n) return;
          setItems(
            hits
              .filter((h) => h.path)
              .map((h, i) => {
                const rel = root && h.path!.startsWith(root) ? h.path!.slice(root.length + 1) : h.path!;
                return {
                  id: `${i}:${h.uri}:${h.name}`,
                  label: h.name,
                  detail: [h.container, rel].filter(Boolean).join(" · "),
                  icon: <SymbolIcon kind={LSP_SYMBOL_KINDS[h.kind] ?? "variable"} />,
                  hit: h,
                };
              }),
          );
          setStatus(servers ? `${hits.length} symbols` : "No running language server can search workspace symbols");
        });
      }, 150);
    },
    [root, seq],
  );
  return (
    <Picker
      open={open}
      onClose={closeOverlay}
      items={items}
      unfiltered
      onQueryChange={onQuery}
      status={status}
      placeholder="Go to symbol in workspace"
      onPick={(i) => void openLocation(i.hit.path!, i.hit.range)}
      emptyText={status === "Searching…" ? "Searching…" : "No matching symbols"}
    />
  );
}

function LanguagePicker({ open }: { open: boolean }) {
  const activeId = useDocs((s) => s.activeId);
  const current = useDocs((s) => (s.activeId ? s.docs[s.activeId]?.languageId : undefined));
  const items = useMemo<PickerItem[]>(
    () => (open ? languageNames().map((n) => ({ id: n, label: n, hint: n === current ? "current" : undefined, icon: <FileText size={14} /> })) : []),
    [open, current],
  );
  return (
    <Picker
      open={open}
      onClose={closeOverlay}
      items={items}
      placeholder="Select language mode"
      onPick={(i) => activeId && setDocLanguage(activeId, i.id)}
    />
  );
}

function EncodingPicker({ open }: { open: boolean }) {
  const doc = useDocs((s) => (s.activeId ? s.docs[s.activeId] : undefined));
  const items = useMemo<(PickerItem & { action: "reopen" | "save"; enc: TextEncoding })[]>(() => {
    if (!open || !doc) return [];
    const encs = Object.keys(ENCODING_LABELS) as TextEncoding[];
    const out: (PickerItem & { action: "reopen" | "save"; enc: TextEncoding })[] = [];
    for (const enc of encs) {
      out.push({ id: `save:${enc}`, action: "save", enc, label: `Save with ${ENCODING_LABELS[enc]}`, hint: enc === doc.encoding ? "current" : undefined });
    }
    if (doc.path) {
      for (const enc of encs) {
        out.push({ id: `reopen:${enc}`, action: "reopen", enc, label: `Reopen with ${ENCODING_LABELS[enc]}`, hint: enc === doc.encoding ? "current" : undefined });
      }
    }
    return out;
  }, [open, doc]);
  return (
    <Picker
      open={open}
      onClose={closeOverlay}
      items={items}
      placeholder="Reopen or save with encoding"
      onPick={(i) => {
        if (!doc) return;
        if (i.action === "save") setSaveEncoding(doc.id, i.enc);
        else void reopenWithEncoding(doc.id, i.enc);
      }}
    />
  );
}

function RecentFolderPicker({ open }: { open: boolean }) {
  const folders = useWorkspace((s) => s.recentFolders);
  const items = useMemo<PickerItem[]>(
    () => folders.map((f) => ({ id: f.path, label: basename(f.path), detail: dirname(f.path), icon: <FolderIcon open={false} size={14} /> })),
    [folders],
  );
  return (
    <Picker
      open={open}
      onClose={closeOverlay}
      items={items}
      placeholder="Open recent folder"
      onPick={(i) => void openRecentFolder(i.id)}
      emptyText="No recent folders"
    />
  );
}

function DialogHost() {
  const dialog = useUi((s) => s.dialogs[0]);
  if (!dialog) return null;
  return <Dialog key={dialog.id} dialog={dialog} />;
}

function Dialog({ dialog }: { dialog: DialogRequest }) {
  const [text, setText] = useState(dialog.input?.value ?? "");
  const error = dialog.input?.validate && text ? dialog.input.validate(text) : null;
  const choose = (value: string) => {
    if (dialog.input && value !== dialog.cancelValue && (error || !text.trim())) return;
    dialog.resolve(value, dialog.input ? text : undefined);
  };
  return (
    <Modal open onClose={() => dialog.resolve(dialog.cancelValue)} label={dialog.title} width={440}>
      <div className="dialog">
        <div className="dialog__title">{dialog.title}</div>
        <div className="dialog__message">{dialog.message}</div>
        {dialog.detail && <div className="dialog__detail">{dialog.detail}</div>}
        {dialog.input && (
          <>
            <input
              className="dialog__input"
              autoFocus
              spellCheck={false}
              aria-label={dialog.title}
              aria-invalid={!!error}
              placeholder={dialog.input.placeholder}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  choose(dialog.buttons[0]!.value);
                }
              }}
            />
            {error && <div className="dialog__error">{error}</div>}
          </>
        )}
        <div className="dialog__buttons">
          {dialog.buttons.map((b, i) => (
            <Button
              key={b.value}
              variant={b.variant ?? "secondary"}
              autoFocus={i === 0 && !dialog.input}
              disabled={!!dialog.input && b.value !== dialog.cancelValue && (!!error || !text.trim())}
              onClick={() => choose(b.value)}
            >
              {b.label}
            </Button>
          ))}
        </div>
      </div>
    </Modal>
  );
}

