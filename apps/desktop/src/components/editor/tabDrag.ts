import { useEffect } from "react";
import { create } from "zustand";
import { moveTab, splitEditor, useDocs, type SplitSide } from "../../documents";

/** Where a dragged tab would land. */
export type DropTarget =
  | { kind: "strip"; groupId: string; index: number }
  | { kind: "body"; groupId: string; zone: "center" | SplitSide };

interface TabDragState {
  /** Set once the pointer has moved far enough to count as a drag. */
  drag: { id: string; fromGroup: string; target: DropTarget | null } | null;
}

export const useTabDrag = create<TabDragState>(() => ({ drag: null }));

let pending: { id: string; fromGroup: string; x: number; y: number } | null = null;
const THRESHOLD = 6;
const EDGE = 0.22;

/** Call on pointerdown on a tab. */
export function armTabDrag(id: string, fromGroup: string, x: number, y: number): void {
  pending = { id, fromGroup, x, y };
}

function stripIndex(strip: HTMLElement, x: number, y: number): number {
  const vertical = strip.dataset.orientation === "vertical";
  const tabs = [...strip.querySelectorAll<HTMLElement>("[data-tab-id]")];
  const i = tabs.findIndex((t) => {
    const r = t.getBoundingClientRect();
    return vertical ? y < r.top + r.height / 2 : x < r.left + r.width / 2;
  });
  return i < 0 ? tabs.length : i;
}

function targetAt(x: number, y: number): DropTarget | null {
  const el = document.elementFromPoint(x, y);
  if (!(el instanceof HTMLElement)) return null;
  const strip = el.closest<HTMLElement>("[data-tab-strip]");
  if (strip?.dataset.groupId) return { kind: "strip", groupId: strip.dataset.groupId, index: stripIndex(strip, x, y) };
  const body = el.closest<HTMLElement>("[data-group-body]");
  if (body?.dataset.groupId) {
    const r = body.getBoundingClientRect();
    const fx = (x - r.left) / r.width;
    const fy = (y - r.top) / r.height;
    let zone: "center" | SplitSide = "center";
    if (fx < EDGE) zone = "left";
    else if (fx > 1 - EDGE) zone = "right";
    else if (fy < EDGE) zone = "up";
    else if (fy > 1 - EDGE) zone = "down";
    return { kind: "body", groupId: body.dataset.groupId, zone };
  }
  return null;
}

function drop(id: string, fromGroup: string, target: DropTarget): void {
  if (target.kind === "strip") {
    let index = target.index;
    if (target.groupId === fromGroup) {
      const from = useDocs.getState().groups[fromGroup]?.tabs.indexOf(id) ?? -1;
      if (from >= 0 && index > from) index--;
    }
    moveTab(id, index, fromGroup, target.groupId);
    return;
  }
  if (target.zone === "center") {
    if (target.groupId !== fromGroup) moveTab(id, Number.MAX_SAFE_INTEGER, fromGroup, target.groupId);
    return;
  }
  // Split the target group and move the tab into the new group.
  const tabs = useDocs.getState().groups[fromGroup]?.tabs ?? [];
  if (target.groupId === fromGroup && tabs.length === 1) return; // nothing would be left behind
  const g = splitEditor(target.zone, target.groupId, null);
  moveTab(id, 0, fromGroup, g);
}

/** Global pointer tracking for tab drags; mount once. */
export function useTabDragController(): void {
  useEffect(() => {
    const move = (e: PointerEvent) => {
      if (!pending) return;
      const d = useTabDrag.getState().drag;
      if (!d && Math.hypot(e.clientX - pending.x, e.clientY - pending.y) < THRESHOLD) return;
      const target = targetAt(e.clientX, e.clientY);
      const prev = d?.target;
      if (d && JSON.stringify(prev) === JSON.stringify(target)) return;
      useTabDrag.setState({ drag: { id: pending.id, fromGroup: pending.fromGroup, target } });
    };
    const up = () => {
      const d = useTabDrag.getState().drag;
      pending = null;
      useTabDrag.setState({ drag: null });
      if (d?.target) drop(d.id, d.fromGroup, d.target);
    };
    const cancel = (e: KeyboardEvent) => {
      if (e.key === "Escape" && useTabDrag.getState().drag) {
        pending = null;
        useTabDrag.setState({ drag: null });
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", cancel, true);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", cancel, true);
    };
  }, []);
}
