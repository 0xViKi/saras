import { useEffect, useRef, type ReactNode } from "react";

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  /** Accessible title. */
  label: string;
  width?: number | string;
  /** Position near the top (palette style) instead of centred. */
  placement?: "top" | "center";
  className?: string;
}

/** Overlay dialog: Escape and clicks outside close it; focus returns to the
 *  previously focused element when it closes. */
export function Modal({ open, onClose, children, label, width = 560, placement = "center", className = "" }: ModalProps) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === "Tab" && panel.current) {
        trapFocus(e, panel.current);
      }
    };
    window.addEventListener("keydown", onKey, true);
    requestAnimationFrame(() => {
      if (panel.current && !panel.current.contains(document.activeElement)) {
        const first = panel.current.querySelector<HTMLElement>("[autofocus], input, button, [tabindex]");
        (first ?? panel.current).focus();
      }
    });
    return () => {
      window.removeEventListener("keydown", onKey, true);
      previous?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className={`ui-modal-backdrop ui-modal-backdrop--${placement}`} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={panel} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} className={`ui-modal ${className}`} style={{ width }}>
        {children}
      </div>
    </div>
  );
}

function trapFocus(e: KeyboardEvent, root: HTMLElement) {
  const focusable = [...root.querySelectorAll<HTMLElement>("button, input, select, textarea, [tabindex]:not([tabindex='-1'])")].filter(
    (el) => !el.hasAttribute("disabled"),
  );
  if (focusable.length === 0) return;
  const first = focusable[0]!;
  const last = focusable[focusable.length - 1]!;
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}
