import { ENCODING_LABELS, type TextEncoding } from "@saras/shared-types";
import { bookmarkLines, documentSymbols, EditorSelection, languageNames } from "@saras/editor";
import { Bookmark, Clock, FileText, Terminal } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button, Modal, Picker, ToastStack, type PickerItem } from "@saras/ui";
import { openFile, reopenWithEncoding, setDocLanguage, setSaveEncoding, useDocs } from "../../documents";
import { ipc } from "../../ipc/client";
import { registry } from "../../state/docRegistry";
import { shortcutFor } from "../../commands/keyboard";
import { runCommand, useCommands } from "../../commands/registry";
import { FileIcon, FolderIcon } from "../../lib/fileIcons";
import { basename, dirname, join } from "../../lib/paths";
import { closeOverlay, dismissToast, reportError, useUi } from "../../state/ui";
import { openRecentFolder, useWorkspace } from "../../state/workspace";
import { useSetting } from "../../settings/store";
import { loadShells, newTerminal, useTerminals } from "../../state/terminal";
import { SettingsPanel } from "../settings/SettingsPanel";
import { KeybindingsPanel } from "../settings/KeybindingsPanel";
import { SymbolIcon } from "../outline/SymbolIcon";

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

function QuickOpen({ open }: { open: boolean }) {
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
      placeholder={root ? `Search files in ${basename(root)} by name` : "Open a folder to search files"}
      status={status && <span><Clock size={11} /> {status}</span>}
      onPick={(i) => void openFile(i.path)}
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
  return (
    <Modal open onClose={() => dialog.resolve(dialog.cancelValue)} label={dialog.title} width={440}>
      <div className="dialog">
        <div className="dialog__title">{dialog.title}</div>
        <div className="dialog__message">{dialog.message}</div>
        {dialog.detail && <div className="dialog__detail">{dialog.detail}</div>}
        <div className="dialog__buttons">
          {dialog.buttons.map((b, i) => (
            <Button key={b.value} variant={b.variant ?? "secondary"} autoFocus={i === 0} onClick={() => dialog.resolve(b.value)}>
              {b.label}
            </Button>
          ))}
        </div>
      </div>
    </Modal>
  );
}

