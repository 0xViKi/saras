import { useEffect, useImperativeHandle, useRef, useState, forwardRef, type ReactNode, type UIEvent } from "react";

export interface VirtualListHandle {
  scrollToIndex(index: number): void;
}

export interface VirtualListProps<T> {
  items: readonly T[];
  rowHeight: number;
  renderRow: (item: T, index: number) => ReactNode;
  getKey: (item: T, index: number) => string;
  className?: string;
  /** Rows rendered beyond the visible area on each side. */
  overscan?: number;
  onScroll?: (e: UIEvent<HTMLDivElement>) => void;
  role?: string;
  ariaLabel?: string;
}

/** Fixed-row-height virtualised list: renders only visible rows, so lists
 *  of hundreds of thousands of entries stay cheap. */
function VirtualListInner<T>(
  { items, rowHeight, renderRow, getKey, className = "", overscan = 8, onScroll, role, ariaLabel }: VirtualListProps<T>,
  ref: React.ForwardedRef<VirtualListHandle>,
) {
  const el = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(0);

  useEffect(() => {
    const node = el.current;
    if (!node) return;
    const ro = new ResizeObserver(() => setHeight(node.clientHeight));
    ro.observe(node);
    setHeight(node.clientHeight);
    return () => ro.disconnect();
  }, []);

  useImperativeHandle(ref, () => ({
    scrollToIndex(index: number) {
      const node = el.current;
      if (!node) return;
      const top = index * rowHeight;
      if (top < node.scrollTop) node.scrollTop = top;
      else if (top + rowHeight > node.scrollTop + node.clientHeight) node.scrollTop = top + rowHeight - node.clientHeight;
    },
  }));

  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const last = Math.min(items.length, Math.ceil((scrollTop + height) / rowHeight) + overscan);
  const rows: ReactNode[] = [];
  for (let i = first; i < last; i++) {
    const item = items[i] as T;
    rows.push(
      <div key={getKey(item, i)} className="ui-vlist__row" style={{ top: i * rowHeight, height: rowHeight }}>
        {renderRow(item, i)}
      </div>,
    );
  }

  return (
    <div
      ref={el}
      className={`ui-vlist ${className}`}
      role={role}
      aria-label={ariaLabel}
      onScroll={(e) => {
        setScrollTop(e.currentTarget.scrollTop);
        onScroll?.(e);
      }}
    >
      <div className="ui-vlist__spacer" style={{ height: items.length * rowHeight }}>
        {rows}
      </div>
    </div>
  );
}

export const VirtualList = forwardRef(VirtualListInner) as <T>(
  props: VirtualListProps<T> & { ref?: React.Ref<VirtualListHandle> },
) => ReturnType<typeof VirtualListInner>;
