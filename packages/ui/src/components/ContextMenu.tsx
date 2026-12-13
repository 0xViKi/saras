import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

export type MenuItem =
  | {
      kind?: "item";
      id: string;
      label: string;
      icon?: ReactNode;
      shortcut?: string;
      danger?: boolean;
      disabled?: boolean;
      onSelect: () => void;
    }
  | { kind: "separator" };

export interface ContextMenuProps {
  x: number;
  y: number;
  items: MenuItem[];
  onClose: () => void;
}

/** Floating menu at a screen position, kept inside the viewport, with
 *  arrow-key navigation. */
export function ContextMenu({ x, y, items, onClose }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const actionable = items.flatMap((it, i) => (it.kind !== "separator" && !it.disabled ? [i] : []));
  const [active, setActive] = useState(-1);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      x: Math.max(4, Math.min(x, window.innerWidth - r.width - 4)),
      y: Math.max(4, Math.min(y, window.innerHeight - r.height - 4)),
    });
    el.focus();
  }, [x, y]);

  useEffect(() => {
    const close = (e: Event) => {
      if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return;
      onClose();
    };
    window.addEventListener("mousedown", close, true);
    window.addEventListener("blur", onClose);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("mousedown", close, true);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);

  const select = (i: number) => {
    const it = items[i];
    if (!it || it.kind === "separator" || it.disabled) return;
    onClose();
    it.onSelect();
  };

  return (
    <div
      ref={ref}
      role="menu"
      tabIndex={-1}
      className="ui-menu"
      style={{ left: pos.x, top: pos.y }}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        const at = actionable.indexOf(active);
        if (e.key === "ArrowDown") setActive(actionable[(at + 1) % actionable.length] ?? -1);
        else if (e.key === "ArrowUp") setActive(actionable[(at - 1 + actionable.length) % actionable.length] ?? -1);
        else if (e.key === "Enter" || e.key === " ") select(active);
        else if (e.key === "Escape") onClose();
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {items.map((it, i) =>
        it.kind === "separator" ? (
          <div key={`sep-${i}`} className="ui-menu__sep" role="separator" />
        ) : (
          <div
            key={it.id}
            role="menuitem"
            aria-disabled={it.disabled}
            className={`ui-menu__item ${it.danger ? "is-danger" : ""} ${i === active ? "is-active" : ""}`}
            onMouseEnter={() => setActive(i)}
            onClick={() => select(i)}
          >
            <span className="ui-menu__icon">{it.icon}</span>
            <span className="ui-menu__label">{it.label}</span>
            {it.shortcut && <span className="ui-menu__shortcut">{it.shortcut}</span>}
          </div>
        ),
      )}
    </div>
  );
}
