import { useCallback, useEffect, useRef, useState } from "react";

export interface DragState {
  source: string;
  label: string;
  x: number;
  y: number;
  target: string | null;
}

/**
 * Pointer-based drag and drop for the explorer. HTML5 drag events are not
 * reliable inside the native webview when OS file drops are enabled, so
 * this follows the pointer directly. Rows mark themselves with
 * `data-drop-dir` (the folder a drop on them targets).
 */
export function useTreeDrag(onDrop: (source: string, targetDir: string) => void) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const pending = useRef<{ source: string; label: string; x: number; y: number } | null>(null);
  const dragRef = useRef<DragState | null>(null);
  dragRef.current = drag;

  const onPointerDown = useCallback((e: React.PointerEvent, source: string, label: string) => {
    if (e.button !== 0) return;
    pending.current = { source, label, x: e.clientX, y: e.clientY };
  }, []);

  useEffect(() => {
    const move = (e: PointerEvent) => {
      const p = pending.current;
      if (!p) return;
      if (!dragRef.current && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 6) return;
      const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-drop-dir]");
      const target = el?.dataset.dropDir ?? null;
      setDrag({ source: p.source, label: p.label, x: e.clientX, y: e.clientY, target });
    };
    const up = () => {
      const d = dragRef.current;
      pending.current = null;
      if (d?.target) onDrop(d.source, d.target);
      setDrag(null);
    };
    const cancel = (e: KeyboardEvent) => {
      if (e.key === "Escape" && dragRef.current) {
        pending.current = null;
        setDrag(null);
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", cancel);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", cancel);
    };
  }, [onDrop]);

  return { drag, onPointerDown };
}
