import {
  Bot,
  ChevronRight,
  Copy,
  FilePlus2,
  FolderOpen,
  FolderPlus,
  ListCollapse,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  X,
  SquareTerminal,
} from "lucide-react";
import { getSetting } from "../../settings/store";
import { addFileToContext } from "../../ai/commands";
import { useCallback, useMemo, useRef, useState } from "react";
import { newTerminal } from "../../state/terminal";
import { useGitDecoration } from "../../state/git";
import { Button, ContextMenu, EmptyState, IconButton, TextInput, VirtualList, type MenuItem, type VirtualListHandle } from "@saras/ui";
import type { DirEntry } from "@saras/shared-types";
import { openFile, useDocs, openToSide } from "../../documents";
import { shortcutFor } from "../../commands/keyboard";
import { runCommand } from "../../commands/registry";
import { FileIcon, FolderIcon } from "../../lib/fileIcons";
import { basename, dirname, relative } from "../../lib/paths";
import { flattenTree, type TreeRow } from "../../state/explorerTree";
import { toast } from "../../state/ui";
import {
  collapseAll,
  createEntry,
  deleteEntry,
  moveEntry,
  openFolderDialog,
  openRecentFolder,
  refreshAll,
  renameEntry,
  select,
  setEditing,
  setFilter,
  toggleDir,
  useWorkspace,
} from "../../state/workspace";
import { useSetting } from "../../settings/store";
import { InlineInput } from "./InlineInput";
import { useTreeDrag } from "./useTreeDrag";

const ROW_H = 24;

type Item = { kind: "row"; row: TreeRow } | { kind: "new"; parent: string; depth: number; entryKind: "file" | "folder" };

export function Explorer() {
  const root = useWorkspace((s) => s.root);
  return (
    <section className="explorer" data-focus-zone="explorer" aria-label="Explorer">
      <header className="sidebar__header">
        <span className="sidebar__title">Explorer</span>
      </header>
      {root ? <FolderTree root={root} /> : <NoFolder />}
    </section>
  );
}

function NoFolder() {
  const recent = useWorkspace((s) => s.recentFolders);
  return (
    <div className="explorer__empty">
      <EmptyState icon={<FolderOpen size={28} strokeWidth={1.4} />} title="No folder open">
        Open a folder to browse its files, or open individual files.
      </EmptyState>
      <div className="explorer__empty-actions">
        <Button variant="primary" onClick={() => void openFolderDialog()}>
          Open Folder
        </Button>
        <Button onClick={() => void runCommand("file.open")}>Open File</Button>
      </div>
      {recent.length > 0 && (
        <div className="explorer__recent">
          <div className="explorer__recent-title">Recent</div>
          {recent.slice(0, 8).map((r) => (
            <button key={r.path} className="explorer__recent-item" title={r.path} onClick={() => void openRecentFolder(r.path)}>
              <FolderIcon open={false} size={14} />
              <span className="explorer__recent-name">{basename(r.path)}</span>
              <span className="explorer__recent-path">{dirname(r.path)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function FolderTree({ root }: { root: string }) {
  const name = useWorkspace((s) => s.name);
  const children = useWorkspace((s) => s.children);
  const expanded = useWorkspace((s) => s.expanded);
  const loading = useWorkspace((s) => s.loading);
  const errors = useWorkspace((s) => s.errors);
  const selected = useWorkspace((s) => s.selected);
  const editing = useWorkspace((s) => s.editing);
  const filter = useWorkspace((s) => s.filter);
  const showHidden = useSetting("explorer.showHidden");
  const activePath = useDocs((s) => (s.activeId ? s.docs[s.activeId]?.path : null));
  const docs = useDocs((s) => s.docs);
  const dirtyPaths = useMemo(() => new Set(Object.values(docs).filter((d) => d.dirty && d.path).map((d) => d.path!)), [docs]);
  const [menu, setMenu] = useState<{ x: number; y: number; entry: DirEntry | null } | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const list = useRef<VirtualListHandle>(null);
  const treeRef = useRef<HTMLDivElement>(null);

  const rows = useMemo(
    () => flattenTree(root, children, expanded, loading, { showHidden, filter }),
    [root, children, expanded, loading, showHidden, filter],
  );

  const items = useMemo<Item[]>(() => {
    const out: Item[] = rows.map((row) => ({ kind: "row", row }));
    if (editing && editing.kind !== "rename") {
      const entryKind = editing.kind === "newFile" ? "file" : "folder";
      if (editing.parent === root) out.unshift({ kind: "new", parent: root, depth: 0, entryKind });
      else {
        const at = out.findIndex((it) => it.kind === "row" && it.row.entry.path === editing.parent);
        if (at >= 0) {
          const depth = (out[at] as { row: TreeRow }).row.depth + 1;
          out.splice(at + 1, 0, { kind: "new", parent: editing.parent, depth, entryKind });
        }
      }
    }
    return out;
  }, [rows, editing, root]);

  const onDrop = useCallback((source: string, target: string) => void moveEntry(source, target), []);
  const { drag, onPointerDown } = useTreeDrag(onDrop);

  const activate = (entry: DirEntry) => {
    select(entry.path);
    if (entry.kind === "directory") toggleDir(entry.path);
    else void openFile(entry.path);
  };

  const moveSelection = (delta: number) => {
    const idx = rows.findIndex((r) => r.entry.path === selected);
    const next = rows[Math.max(0, Math.min(rows.length - 1, idx + delta))];
    if (next) {
      select(next.entry.path);
      list.current?.scrollToIndex(rows.indexOf(next));
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const row = rows.find((r) => r.entry.path === selected);
    switch (e.key) {
      case "ArrowDown":
        moveSelection(1);
        break;
      case "ArrowUp":
        moveSelection(-1);
        break;
      case "Home":
        moveSelection(-rows.length);
        break;
      case "End":
        moveSelection(rows.length);
        break;
      case "ArrowRight":
        if (row?.entry.kind === "directory") {
          if (!row.expanded) toggleDir(row.entry.path, true);
          else moveSelection(1);
        }
        break;
      case "ArrowLeft":
        if (row?.entry.kind === "directory" && row.expanded) toggleDir(row.entry.path, false);
        else if (row) {
          const parent = dirname(row.entry.path);
          if (parent !== root) select(parent);
        }
        break;
      case "Enter":
        if (row) activate(row.entry);
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  const copy = (text: string) =>
    navigator.clipboard.writeText(text).then(
      () => toast("success", "Copied to clipboard"),
      () => toast("danger", "Could not copy to clipboard"),
    );

  const menuItems = (entry: DirEntry | null): MenuItem[] => {
    const dir = entry ? (entry.kind === "directory" ? entry.path : dirname(entry.path)) : root;
    const items: MenuItem[] = [];
    if (entry && entry.kind !== "directory") {
      items.push({ id: "open", label: "Open", onSelect: () => void openFile(entry.path) });
      items.push({ id: "openToSide", label: "Open to the Side", onSelect: () => void openToSide(entry.path) });
      if (getSetting("ai.enabled")) items.push({ id: "aiContext", label: "Add to AI Context", icon: <Bot size={14} />, onSelect: () => void addFileToContext(entry.path) });
      items.push({ kind: "separator" });
    }
    items.push(
      { id: "newFile", label: "New File…", icon: <FilePlus2 size={14} />, onSelect: () => setEditing({ kind: "newFile", parent: dir }) },
      { id: "newFolder", label: "New Folder…", icon: <FolderPlus size={14} />, onSelect: () => setEditing({ kind: "newFolder", parent: dir }) },
    );
    if (entry) {
      items.push(
        { kind: "separator" },
        { id: "rename", label: "Rename…", icon: <Pencil size={14} />, shortcut: shortcutFor("explorer.rename"), onSelect: () => setEditing({ kind: "rename", path: entry.path }) },
        { id: "delete", label: "Delete", icon: <Trash2 size={14} />, danger: true, shortcut: shortcutFor("explorer.delete"), onSelect: () => void deleteEntry(entry.path) },
        { kind: "separator" },
        { id: "copyPath", label: "Copy Path", icon: <Copy size={14} />, onSelect: () => void copy(entry.path) },
        { id: "copyRel", label: "Copy Relative Path", onSelect: () => void copy(relative(root, entry.path) ?? entry.path) },
      );
    }
    if (dir) {
      items.push(
        { kind: "separator" },
        { id: "openInTerminal", label: "Open in Integrated Terminal", icon: <SquareTerminal size={14} />, onSelect: () => void newTerminal({ cwd: dir }) },
      );
    }
    return items;
  };

  return (
    <div className="explorer__body">
      <div className="explorer__root">
        <span className="explorer__root-name" title={root}>
          {name}
        </span>
        <div className="explorer__root-actions">
          <IconButton size="sm" label="New File" onClick={() => void runCommand("explorer.newFile")}>
            <FilePlus2 size={14} />
          </IconButton>
          <IconButton size="sm" label="New Folder" onClick={() => void runCommand("explorer.newFolder")}>
            <FolderPlus size={14} />
          </IconButton>
          <IconButton size="sm" label="Filter" active={filterOpen} onClick={() => setFilterOpen((v) => !v)}>
            <Search size={14} />
          </IconButton>
          <IconButton size="sm" label="Refresh" onClick={refreshAll}>
            <RefreshCw size={13} />
          </IconButton>
          <IconButton size="sm" label="Collapse All" onClick={collapseAll}>
            <ListCollapse size={14} />
          </IconButton>
        </div>
      </div>
      {(filterOpen || filter) && (
        <div className="explorer__filter">
          <TextInput
            autoFocus
            icon={<Search size={13} />}
            placeholder="Filter loaded files"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setFilter("");
                setFilterOpen(false);
                treeRef.current?.focus();
              }
            }}
          />
          {filter && (
            <IconButton size="sm" label="Clear filter" onClick={() => setFilter("")}>
              <X size={13} />
            </IconButton>
          )}
        </div>
      )}
      {errors[root] && <div className="explorer__error">{errors[root]}</div>}
      <div
        ref={treeRef}
        className={`explorer__tree ${drag?.target === root ? "is-drop-target" : ""}`}
        tabIndex={0}
        role="tree"
        aria-label="Files"
        data-drop-dir={root}
        onKeyDown={onKeyDown}
        onContextMenu={(e) => {
          if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains("ui-vlist")) {
            e.preventDefault();
            setMenu({ x: e.clientX, y: e.clientY, entry: null });
          }
        }}
      >
        {items.length === 0 && !loading[root] ? (
          <div className="explorer__hint">{filter ? "No loaded files match." : "This folder is empty."}</div>
        ) : (
          <VirtualList
            ref={list}
            items={items}
            rowHeight={ROW_H}
            getKey={(it) => (it.kind === "row" ? it.row.entry.path : `new:${it.parent}`)}
            renderRow={(it) =>
              it.kind === "new" ? (
                <div className="tree-row is-editing" style={{ paddingLeft: 10 + it.depth * 14 }}>
                  <span className="tree-row__chevron" />
                  {it.entryKind === "folder" ? <FolderIcon open={false} /> : <FileIcon path="" />}
                  <InlineInput
                    initial=""
                    onCommit={async (v) => {
                      setEditing(null);
                      const created = await createEntry(it.parent, v, it.entryKind);
                      if (created && it.entryKind === "file") void openFile(created);
                    }}
                    onCancel={() => setEditing(null)}
                  />
                </div>
              ) : (
                <Row
                  row={it.row}
                  selected={selected === it.row.entry.path}
                  active={activePath === it.row.entry.path}
                  dirty={dirtyPaths.has(it.row.entry.path)}
                  renaming={editing?.kind === "rename" && editing.path === it.row.entry.path}
                  dropTarget={!!drag && drag.target === it.row.entry.path && it.row.entry.kind === "directory"}
                  error={errors[it.row.entry.path]}
                  onClick={() => activate(it.row.entry)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    select(it.row.entry.path);
                    setMenu({ x: e.clientX, y: e.clientY, entry: it.row.entry });
                  }}
                  onPointerDown={(e) => onPointerDown(e, it.row.entry.path, it.row.entry.name)}
                />
              )
            }
          />
        )}
      </div>
      {drag && (
        <div className="drag-ghost" style={{ left: drag.x + 12, top: drag.y + 8 }}>
          {drag.label}
        </div>
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.entry)} onClose={() => setMenu(null)} />}
    </div>
  );
}

interface RowProps {
  row: TreeRow;
  selected: boolean;
  active: boolean;
  dirty: boolean;
  renaming: boolean;
  dropTarget: boolean;
  error: string | undefined;
  onClick: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onPointerDown: (e: React.PointerEvent) => void;
}

function Row({ row, selected, active, dirty, renaming, dropTarget, error, onClick, onContextMenu, onPointerDown }: RowProps) {
  const { entry, depth, expanded } = row;
  const isDir = entry.kind === "directory";
  const git = useGitDecoration(entry.path, isDir);
  return (
    <div
      role="treeitem"
      aria-selected={selected}
      aria-expanded={isDir ? expanded : undefined}
      className={`tree-row ${selected ? "is-selected" : ""} ${active ? "is-active" : ""} ${dropTarget ? "is-drop-target" : ""} ${entry.hidden ? "is-hidden" : ""}`}
      style={{ paddingLeft: 10 + depth * 14 }}
      title={error ?? entry.path}
      data-drop-dir={isDir ? entry.path : dirname(entry.path)}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onPointerDown={renaming ? undefined : onPointerDown}
    >
      {Array.from({ length: depth }, (_, i) => (
        <span key={i} className="tree-row__guide" style={{ left: 17 + i * 14 }} />
      ))}
      <span className={`tree-row__chevron ${expanded ? "is-open" : ""}`}>{isDir && <ChevronRight size={13} strokeWidth={2} />}</span>
      {isDir ? <FolderIcon open={expanded} /> : <FileIcon path={entry.path} />}
      {renaming ? (
        <InlineInput initial={entry.name} onCommit={(v) => { setEditing(null); void renameEntry(entry.path, v); }} onCancel={() => setEditing(null)} />
      ) : (
        <span className={`tree-row__name ${error ? "has-error" : ""} ${git.kind ? `git-${git.kind}` : ""}`}>{entry.name}</span>
      )}
      {git.letter && <span className={`tree-row__git git-${git.kind}`} title={`Git: ${git.kind}`}>{git.letter}</span>}
      {dirty && <span className="tree-row__dirty" aria-label="unsaved changes" />}
      {row.loading && <span className="tree-row__spinner" aria-label="loading" />}
    </div>
  );
}
