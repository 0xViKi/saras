import { Columns2, GitCompare, Wrench, Pin, Rows2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ContextMenu, IconButton, type MenuItem } from "@saras/ui";
import {
  activateDoc,
  closeAllInGroup,
  closeDoc,
  closeGroup,
  closeOthers,
  closeSaved,
  closeToRight,
  docTitle,
  focusGroup,
  moveEditorToSide,
  newUntitled,
  splitEditor,
  togglePin,
  useDocs,
  type DocMeta,
} from "../../documents";
import { shortcutFor } from "../../commands/keyboard";
import { FileIcon } from "../../lib/fileIcons";
import { basename, dirname, relative } from "../../lib/paths";
import { toast } from "../../state/ui";
import { useGitDecoration } from "../../state/git";
import { useWorkspace } from "../../state/workspace";
import { armTabDrag, useTabDrag } from "./tabDrag";

/** Disambiguate tabs that share a file name by showing their folder. */
function useTabDescriptions(docs: DocMeta[]): Record<string, string> {
  const root = useWorkspace((s) => s.root);
  const byName = new Map<string, number>();
  for (const d of docs) byName.set(docTitle(d), (byName.get(docTitle(d)) ?? 0) + 1);
  const out: Record<string, string> = {};
  for (const d of docs) {
    if (d.path && (byName.get(docTitle(d)) ?? 0) > 1) {
      const dir = dirname(d.path);
      out[d.id] = (root && relative(root, dir)) || basename(dir);
    }
  }
  return out;
}

export function TabBar({ groupId, vertical = false }: { groupId: string; vertical?: boolean }) {
  const group = useDocs((s) => s.groups[groupId]);
  const docs = useDocs((s) => s.docs);
  const isActiveGroup = useDocs((s) => s.activeGroupId === groupId);
  const groupCount = useDocs((s) => Object.keys(s.groups).length);
  const drag = useTabDrag((s) => s.drag);
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const strip = useRef<HTMLDivElement>(null);
  const activeId = group?.activeId ?? null;
  const list = (group?.tabs ?? []).map((id) => docs[id]).filter((d): d is DocMeta => !!d);
  const descriptions = useTabDescriptions(list);
  const dropIndex = drag?.target?.kind === "strip" && drag.target.groupId === groupId ? drag.target.index : null;

  // Keep the active tab in view.
  useEffect(() => {
    strip.current
      ?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(activeId ?? "")}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId]);

  const menuItems = (id: string): MenuItem[] => {
    const doc = docs[id];
    return [
      { id: "close", label: "Close", shortcut: shortcutFor("editor.close"), onSelect: () => void closeDoc(id, { groupId }) },
      { id: "closeOthers", label: "Close Others", onSelect: () => void closeOthers(id, groupId) },
      { id: "closeRight", label: "Close to the Right", onSelect: () => void closeToRight(id, groupId) },
      { id: "closeSaved", label: "Close Saved", onSelect: () => void closeSaved(groupId) },
      { id: "closeAll", label: "Close All in Group", onSelect: () => void closeAllInGroup(groupId) },
      { kind: "separator" },
      { id: "pin", label: doc?.pinned ? "Unpin" : "Pin", icon: <Pin size={13} />, onSelect: () => togglePin(id) },
      { kind: "separator" },
      {
        id: "splitRight",
        label: "Split Right",
        icon: <Columns2 size={13} />,
        onSelect: () => {
          activateDoc(id, groupId);
          splitEditor("right", groupId, id);
        },
      },
      {
        id: "splitDown",
        label: "Split Down",
        icon: <Rows2 size={13} />,
        onSelect: () => {
          activateDoc(id, groupId);
          splitEditor("down", groupId, id);
        },
      },
      {
        id: "moveRight",
        label: "Move to Group on the Right",
        disabled: list.length < 2 && groupCount < 2,
        onSelect: () => {
          activateDoc(id, groupId);
          moveEditorToSide("right", false);
        },
      },
      { kind: "separator" },
      {
        id: "copyPath",
        label: "Copy Path",
        disabled: !doc?.path,
        onSelect: () => doc?.path && void navigator.clipboard.writeText(doc.path).then(() => toast("success", "Copied to clipboard")),
      },
    ];
  };

  return (
    <div className={`tab-bar ${vertical ? "tab-bar--vertical" : ""} ${isActiveGroup ? "is-active-group" : ""}`}>
      <div
        ref={strip}
        className="tab-bar__strip"
        role="tablist"
        aria-label="Open editors"
        aria-orientation={vertical ? "vertical" : "horizontal"}
        data-tab-strip=""
        data-group-id={groupId}
        data-orientation={vertical ? "vertical" : "horizontal"}
        onDoubleClick={(e) => {
          if (e.target !== e.currentTarget) return;
          focusGroup(groupId);
          newUntitled({ groupId });
        }}
        onWheel={(e) => {
          if (!vertical && strip.current && Math.abs(e.deltaY) > Math.abs(e.deltaX)) strip.current.scrollLeft += e.deltaY;
        }}
      >
        {list.map((doc, i) => (
          <div
            key={doc.id}
            data-tab-id={doc.id}
            role="tab"
            aria-selected={doc.id === activeId}
            tabIndex={-1}
            className={`tab ${doc.id === activeId ? "is-active" : ""} ${doc.dirty ? "is-dirty" : ""} ${doc.pinned ? "is-pinned" : ""} ${
              drag?.id === doc.id && drag.fromGroup === groupId ? "is-dragging" : ""
            } ${dropIndex === i ? "drop-before" : ""}`}
            title={doc.path ?? docTitle(doc)}
            onPointerDown={(e) => {
              if (e.button === 0) {
                armTabDrag(doc.id, groupId, e.clientX, e.clientY);
                activateDoc(doc.id, groupId);
              }
            }}
            onAuxClick={(e) => {
              if (e.button === 1) {
                e.preventDefault();
                void closeDoc(doc.id, { groupId });
              }
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ x: e.clientX, y: e.clientY, id: doc.id });
            }}
          >
            {doc.diff ? (
              <GitCompare size={14} className="tab__diff-icon" />
            ) : doc.tool ? (
              <Wrench size={14} className="tab__diff-icon" />
            ) : (
              <FileIcon path={doc.path ?? "untitled.txt"} size={14} />
            )}
            <TabLabel doc={doc} />
            {descriptions[doc.id] && <span className="tab__desc">{descriptions[doc.id]}</span>}
            <button
              type="button"
              className="tab__close"
              aria-label={doc.pinned ? "Unpin" : `Close ${docTitle(doc)}`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                if (doc.pinned) togglePin(doc.id);
                else void closeDoc(doc.id, { groupId });
              }}
            >
              {doc.pinned ? <Pin size={12} /> : <X size={13} className="tab__x" />}
              {!doc.pinned && <span className="tab__dot" />}
            </button>
          </div>
        ))}
        {dropIndex === list.length && <div className="tab-bar__drop-end" />}
      </div>
      {!vertical && (
        <div className="tab-bar__actions">
          <IconButton label="Split Editor Right" size="sm" onClick={() => splitEditor("right", groupId)}>
            <Columns2 size={14} />
          </IconButton>
          {groupCount > 1 && (
            <IconButton label="Close Group" size="sm" onClick={() => void closeGroup(groupId)}>
              <X size={14} />
            </IconButton>
          )}
        </div>
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.id)} onClose={() => setMenu(null)} />}
    </div>
  );
}

function TabLabel({ doc }: { doc: DocMeta }) {
  const git = useGitDecoration(doc.diff ? null : doc.path);
  return (
    <span className={`tab__label ${doc.conflict === "deleted" ? "is-deleted" : ""} ${git.kind ? `git-${git.kind}` : ""}`}>{docTitle(doc)}</span>
  );
}
