import { useCallback, useRef } from "react";

export interface SplitterProps {
  /** Current size of the panel being resized, in px. */
  size: number;
  min: number;
  max: number;
  onResize: (size: number) => void;
  onResizeEnd?: (size: number) => void;
  /** Which side of the splitter the resized panel is on. */
  side: "left" | "right" | "top" | "bottom";
  /** Double-click resets to this size. */
  defaultSize?: number;
}

/** Drag handle for resizing an adjacent panel. Keyboard accessible with the
 *  arrow keys. */
export function Splitter({ size, min, max, onResize, onResizeEnd, side, defaultSize }: SplitterProps) {
  const start = useRef<{ pos: number; size: number } | null>(null);
  const vertical = side === "left" || side === "right";
  const sign = side === "left" || side === "top" ? 1 : -1;
  const clamp = useCallback((v: number) => Math.round(Math.max(min, Math.min(max, v))), [min, max]);

  return (
    <div
      role="separator"
      aria-orientation={vertical ? "vertical" : "horizontal"}
      aria-valuenow={size}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      className={`ui-splitter ui-splitter--${vertical ? "v" : "h"}`}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { pos: vertical ? e.clientX : e.clientY, size };
        document.body.classList.add(vertical ? "is-resizing-x" : "is-resizing-y");
      }}
      onPointerMove={(e) => {
        if (!start.current) return;
        const delta = (vertical ? e.clientX : e.clientY) - start.current.pos;
        onResize(clamp(start.current.size + sign * delta));
      }}
      onPointerUp={() => {
        if (!start.current) return;
        start.current = null;
        document.body.classList.remove("is-resizing-x", "is-resizing-y");
        onResizeEnd?.(size);
      }}
      onDoubleClick={() => {
        if (defaultSize !== undefined) {
          onResize(defaultSize);
          onResizeEnd?.(defaultSize);
        }
      }}
      onKeyDown={(e) => {
        const grow = vertical ? (e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0) : e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
        if (!grow) return;
        e.preventDefault();
        const next = clamp(size + grow * sign * 16);
        onResize(next);
        onResizeEnd?.(next);
      }}
    />
  );
}
