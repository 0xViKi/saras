import { Loader2 } from "lucide-react";
import { Fragment, useRef } from "react";
import { focusGroup, setSplitSizes, useDocs, type LayoutNode } from "../../documents";
import { registry } from "../../state/docRegistry";
import { useLayout } from "../../state/layout";
import { getSetting, useSettings } from "../../settings/store";
import { Welcome } from "../welcome/Welcome";
import { Breadcrumbs } from "./Breadcrumbs";
import { DocBanners } from "./DocBanners";
import { DocError } from "./DocError";
import { ToolView } from "../tools/ToolView";
import { lazy, Suspense } from "react";
import { isWhiteboardLanguage, useDiagramMode } from "../../state/diagramMode";
import { DiffView } from "../viewers/DiffView";
import { HexView } from "../viewers/HexView";
import { LargeFileView } from "../viewers/LargeFileView";
import { EditorHost } from "./EditorHost";
import { TabBar } from "./TabBar";
import { useTabDrag, useTabDragController } from "./tabDrag";

const ExcalidrawView = lazy(() => import("../diagrams/ExcalidrawView").then((m) => ({ default: m.ExcalidrawView })));

export function EditorArea() {
  useTabDragController();
  const layout = useDocs((s) => s.layout);
  const empty = useDocs((s) => Object.values(s.groups).every((g) => g.tabs.length === 0));
  if (empty && layout.kind === "group") return <Welcome />;
  return (
    <div className="editor-area">
      <LayoutView node={layout} />
    </div>
  );
}

function LayoutView({ node }: { node: LayoutNode }) {
  if (node.kind === "group") return <EditorGroupView groupId={node.id} />;
  return <SplitView node={node} />;
}

function SplitView({ node }: { node: Extract<LayoutNode, { kind: "split" }> }) {
  const container = useRef<HTMLDivElement>(null);
  const row = node.dir === "row";

  const startResize = (index: number, e: React.PointerEvent) => {
    const el = container.current;
    if (!el) return;
    e.preventDefault();
    const rect = el.getBoundingClientRect();
    const total = row ? rect.width : rect.height;
    const start = row ? e.clientX : e.clientY;
    const sizes = [...node.sizes];
    document.body.classList.add(row ? "is-resizing-x" : "is-resizing-y");
    const move = (ev: PointerEvent) => {
      const delta = ((row ? ev.clientX : ev.clientY) - start) / total;
      const next = [...sizes];
      const pair = sizes[index]! + sizes[index + 1]!;
      const a = Math.min(pair - 0.08, Math.max(0.08, sizes[index]! + delta));
      next[index] = a;
      next[index + 1] = pair - a;
      useDocs.setState((s) => ({ layout: setSplitSizes(s.layout, node.id, next) }));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("is-resizing-x", "is-resizing-y");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const equalise = () => {
    const n = node.children.length;
    useDocs.setState((s) => ({ layout: setSplitSizes(s.layout, node.id, Array.from({ length: n }, () => 1 / n)) }));
  };

  return (
    <div ref={container} className={`editor-split editor-split--${node.dir}`}>
      {node.children.map((child, i) => (
        <Fragment key={child.id}>
          {i > 0 && (
            <div
              role="separator"
              aria-orientation={row ? "vertical" : "horizontal"}
              className={`editor-split__sash editor-split__sash--${row ? "v" : "h"}`}
              onPointerDown={(e) => startResize(i - 1, e)}
              onDoubleClick={equalise}
            />
          )}
          <div className="editor-split__pane" style={{ flexGrow: node.sizes[i] ?? 1, flexBasis: 0 }}>
            <LayoutView node={child} />
          </div>
        </Fragment>
      ))}
    </div>
  );
}

function EditorGroupView({ groupId }: { groupId: string }) {
  const doc = useDocs((s) => {
    const id = s.groups[groupId]?.activeId;
    return id ? s.docs[id] : undefined;
  });
  const isActive = useDocs((s) => s.activeGroupId === groupId);
  const multiple = useDocs((s) => Object.keys(s.groups).length > 1);
  const zen = useLayout((s) => s.zen);
  useSettings((s) => s.settings);
  const breadcrumbs = getSetting("workbench.breadcrumbs") && !zen;
  const vertical = getSetting("workbench.tabLayout") === "vertical";
  const verticalWidth = getSetting("workbench.verticalTabsWidth");
  const hideTabs = zen && getSetting("workbench.zenHideTabs");
  const dropZone = useTabDrag((s) =>
    s.drag?.target?.kind === "body" && s.drag.target.groupId === groupId ? s.drag.target.zone : null,
  );
  const ready = doc?.status === "ready" && registry.has(doc.id);
  const asText = useDiagramMode((s) => (doc ? !!s.text[doc.id] : false));
  const whiteboard = ready && !!doc && isWhiteboardLanguage(doc.languageId) && !asText;

  return (
    <section
      className={`editor-group ${vertical ? "editor-group--vertical-tabs" : ""} ${isActive && multiple ? "is-active" : ""}`}
      aria-label="Editor group"
      data-group={groupId}
      onFocusCapture={() => focusGroup(groupId)}
      onPointerDownCapture={() => focusGroup(groupId)}
    >
      {!hideTabs && vertical && (
        <div className="editor-group__vtabs" style={{ width: verticalWidth }}>
          <TabBar groupId={groupId} vertical />
        </div>
      )}
      <div className="editor-group__main">
        {!hideTabs && !vertical && <TabBar groupId={groupId} />}
        {doc && breadcrumbs && <Breadcrumbs doc={doc} focused={isActive} />}
        {doc && ready && <DocBanners doc={doc} />}
        <div className="editor-group__body" data-group-body="" data-group-id={groupId}>
          <EditorHost groupId={groupId} docId={ready && !whiteboard ? doc.id : null} visible={ready && !whiteboard} />
          {whiteboard && (
            <Suspense fallback={<div className="editor-area__loading"><Loader2 size={18} className="spin" /> Loading the whiteboard…</div>}>
              <ExcalidrawView key={`${groupId}:${doc.id}`} doc={doc} />
            </Suspense>
          )}
          {doc?.status === "loading" && (
            <div className="editor-area__loading">
              <Loader2 size={18} className="spin" /> Opening…
            </div>
          )}
          {doc?.status === "error" && <DocError doc={doc} />}
          {doc?.status === "viewer" && doc.viewer === "large" && <LargeFileView key={doc.id} doc={doc} />}
          {doc?.status === "viewer" && doc.viewer === "hex" && <HexView key={doc.id} doc={doc} />}
          {doc?.status === "viewer" && doc.viewer === "diff" && doc.diff && <DiffView key={doc.id} doc={doc} />}
          {doc?.status === "viewer" && doc.viewer === "tool" && doc.tool && <ToolView key={doc.id} doc={doc} />}
          {!doc && <div className="editor-group__empty">No editor open in this group</div>}
          {dropZone && <div className={`editor-group__drop editor-group__drop--${dropZone}`} />}
        </div>
      </div>
    </section>
  );
}
