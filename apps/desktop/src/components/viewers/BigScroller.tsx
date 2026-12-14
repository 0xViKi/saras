import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * Vertical scrolling over millions of rows. Browsers cap element heights
 * (a 12-million-line file would need a 250-million-pixel element), so the
 * view keeps a `top` row index and draws its own scrollbar instead of using
 * native scrolling. Horizontal scrolling of the content stays native.
 */
export function BigScroller({
  count,
  rowHeight,
  top,
  onTop,
  children,
  label,
}: {
  count: number;
  rowHeight: number;
  top: number;
  onTop: (top: number) => void;
  /** Render rows `first..first+visible`. */
  children: (first: number, visible: number) => ReactNode;
  label: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  const drag = useRef<{ y: number; top: number } | null>(null);
  const wheelRest = useRef(0);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    setHeight(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  const visible = Math.max(1, Math.floor(height / rowHeight));
  const maxTop = Math.max(0, count - visible);
  const clamp = (t: number) => Math.max(0, Math.min(maxTop, Math.round(t)));
  useEffect(() => {
    if (top > maxTop) onTop(maxTop);
  }, [top, maxTop, onTop]);

  const track = height;
  const thumb = count > visible ? Math.max(28, (track * visible) / count) : track;
  const thumbTop = maxTop > 0 ? ((track - thumb) * Math.min(top, maxTop)) / maxTop : 0;

  return (
    <div
      ref={ref}
      className="big-scroller"
      onWheel={(e) => {
        if (Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
        const px = e.deltaMode === 1 ? e.deltaY * rowHeight : e.deltaMode === 2 ? e.deltaY * height : e.deltaY;
        wheelRest.current += px / rowHeight;
        const whole = Math.trunc(wheelRest.current);
        if (whole !== 0) {
          wheelRest.current -= whole;
          onTop(clamp(top + whole));
        }
      }}
    >
      <div className="big-scroller__content">{height > 0 && children(Math.min(top, maxTop), visible + 1)}</div>
      {count > visible && (
        <div
          className="big-scroller__track"
          role="scrollbar"
          aria-label={label}
          aria-orientation="vertical"
          aria-valuemin={0}
          aria-valuemax={maxTop}
          aria-valuenow={top}
          onPointerDown={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const y = e.clientY - r.top;
            if (y < thumbTop || y > thumbTop + thumb) {
              // Click on the track: jump there, then drag from the thumb.
              const t = clamp(((y - thumb / 2) / Math.max(1, track - thumb)) * maxTop);
              onTop(t);
              drag.current = { y: e.clientY, top: t };
            } else {
              drag.current = { y: e.clientY, top };
            }
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!drag.current) return;
            const dy = e.clientY - drag.current.y;
            onTop(clamp(drag.current.top + (dy / Math.max(1, track - thumb)) * maxTop));
          }}
          onPointerUp={() => (drag.current = null)}
        >
          <div className="big-scroller__thumb" style={{ top: thumbTop, height: thumb }} />
        </div>
      )}
    </div>
  );
}

/** Row height in pixels for the editor font settings. */
export function rowHeightFor(fontSize: number, lineHeight: number): number {
  return Math.max(12, Math.round(fontSize * lineHeight));
}
