import { Pin, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ContextMenu, type MenuItem } from "@saras/ui";
import {
  activateDoc,
  closeDoc,
  closeOthers,
  closeSaved,
  closeToRight,
  closeAll,
  docTitle,
  moveTab,
  newUntitled,
  togglePin,
  useDocs,
  type DocMeta,
} from "../../documents";
import { shortcutFor } from "../../commands/keyboard";
import { FileIcon } from "../../lib/fileIcons";
import { basename, dirname, relative } from "../../lib/paths";
import { toast } from "../../state/ui";
import { useWorkspace } from "../../state/workspace";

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

export function TabBar() {
  const order = useDocs((s) => s.order);
  const docs = useDocs((s) => s.docs);
  const activeId = useDocs((s) => s.activeId);
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const [drag, setDrag] = useState<{ id: string; index: number; x: number } | null>(null);
  const pending = useRef<{ id: string; x: number } | null>(null);
  const strip = useRef<HTMLDivElement>(null);
  const list = order.map((id) => docs[id]).filter((d): d is DocMeta => !!d);
  const descriptions = useTabDescriptions(list);

  // Keep the active tab in view.
  useEffect(() => {
    strip.current?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(activeId ?? "")}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId]);

  useEffect(() => {
    const dropIndex = (x: number) => {
      const tabs = [...(strip.current?.querySelectorAll<HTMLElement>("[data-tab-id]") ?? [])];
      const i = tabs.findIndex((t) => {
        const r = t.getBoundingClientRect();
        return x < r.left + r.width / 2;
      });
      return i < 0 ? tabs.length : i;
    };
    const move = (e: PointerEvent) => {
      const p = pending.current;
      if (!p) return;
      if (!drag && Math.abs(e.clientX - p.x) < 6) return;
      setDrag({ id: p.id, index: dropIndex(e.clientX), x: e.clientX });
    };
    const up = () => {
      if (drag) {
        const from = useDocs.getState().order.indexOf(drag.id);
        moveTab(drag.id, drag.index > from ? drag.index - 1 : drag.index);
      }
      pending.current = null;
      setDrag(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, [drag]);

  const menuItems = (id: string): MenuItem[] => {
    const doc = docs[id];
    return [
      { id: "close", label: "Close", shortcut: shortcutFor("editor.close"), onSelect: () => void closeDoc(id) },
      { id: "closeOthers", label: "Close Others", onSelect: () => void closeOthers(id) },
      { id: "closeRight", label: "Close to the Right", onSelect: () => void closeToRight(id) },
      { id: "closeSaved", label: "Close Saved", onSelect: () => void closeSaved() },
      { id: "closeAll", label: "Close All", onSelect: () => void closeAll() },
      { kind: "separator" },
      { id: "pin", label: doc?.pinned ? "Unpin" : "Pin", icon: <Pin size={13} />, onSelect: () => togglePin(id) },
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
    <div className="tab-bar">
      <div
        ref={strip}
        className="tab-bar__strip"
        role="tablist"
        aria-label="Open editors"
        onDoubleClick={(e) => e.target === e.currentTarget && newUntitled()}
        onWheel={(e) => {
          if (strip.current && Math.abs(e.deltaY) > Math.abs(e.deltaX)) strip.current.scrollLeft += e.deltaY;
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
              drag?.id === doc.id ? "is-dragging" : ""
            } ${drag && drag.index === i && drag.id !== doc.id ? "drop-before" : ""}`}
            title={doc.path ?? docTitle(doc)}
            onPointerDown={(e) => {
              if (e.button === 0) {
                pending.current = { id: doc.id, x: e.clientX };
                activateDoc(doc.id);
              }
            }}
            onAuxClick={(e) => {
              if (e.button === 1) {
                e.preventDefault();
                void closeDoc(doc.id);
              }
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ x: e.clientX, y: e.clientY, id: doc.id });
            }}
          >
            {doc.path ? <FileIcon path={doc.path} size={14} /> : <FileIcon path="untitled.txt" size={14} />}
            <span className={`tab__label ${doc.conflict === "deleted" ? "is-deleted" : ""}`}>{docTitle(doc)}</span>
            {descriptions[doc.id] && <span className="tab__desc">{descriptions[doc.id]}</span>}
            <button
              type="button"
              className="tab__close"
              aria-label={doc.pinned ? "Unpin" : `Close ${docTitle(doc)}`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                if (doc.pinned) togglePin(doc.id);
                else void closeDoc(doc.id);
              }}
            >
              {doc.pinned ? <Pin size={12} /> : <X size={13} className="tab__x" />}
              {!doc.pinned && <span className="tab__dot" />}
            </button>
          </div>
        ))}
        {drag && drag.index === list.length && <div className="tab-bar__drop-end" />}
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.id)} onClose={() => setMenu(null)} />}
    </div>
  );
}
