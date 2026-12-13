import type { ReactNode } from "react";

export interface BannerProps {
  tone: "info" | "warning" | "danger" | "success";
  icon?: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
}

/** Inline message strip shown above content (e.g. "file changed on disk"). */
export function Banner({ tone, icon, children, actions }: BannerProps) {
  return (
    <div className={`ui-banner ui-banner--${tone}`} role={tone === "danger" ? "alert" : "status"}>
      {icon && <span className="ui-banner__icon">{icon}</span>}
      <div className="ui-banner__text">{children}</div>
      {actions && <div className="ui-banner__actions">{actions}</div>}
    </div>
  );
}

export interface ToastData {
  id: number;
  tone: "info" | "warning" | "danger" | "success";
  message: string;
  detail?: string;
}

export function ToastStack({ toasts, onDismiss }: { toasts: ToastData[]; onDismiss: (id: number) => void }) {
  return (
    <div className="ui-toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`ui-toast ui-toast--${t.tone}`} role={t.tone === "danger" ? "alert" : "status"}>
          <div className="ui-toast__bar" />
          <div className="ui-toast__body">
            <div className="ui-toast__msg">{t.message}</div>
            {t.detail && <div className="ui-toast__detail">{t.detail}</div>}
          </div>
          <button className="ui-toast__close" aria-label="Dismiss" onClick={() => onDismiss(t.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

export function EmptyState({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="ui-empty">
      {icon && <div className="ui-empty__icon">{icon}</div>}
      <div className="ui-empty__title">{title}</div>
      {children && <div className="ui-empty__body">{children}</div>}
    </div>
  );
}
