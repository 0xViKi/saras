import { create } from "zustand";
import type { ToastData } from "@saras/ui";
import { AppError } from "../ipc/errors";

export type Overlay =
  | "none"
  | "palette"
  | "quickOpen"
  | "settings"
  | "keybindings"
  | "language"
  | "encoding"
  | "recentFolders"
  | "symbols"
  | "bookmarks"
  | "shells"
  | "branches"
  | "workspaceSymbols"
  | "snippets"
  | "aiFiles"
  | "diagramTemplates";

export interface DialogButton<V extends string> {
  value: V;
  label: string;
  variant?: "primary" | "secondary" | "danger" | "ghost";
}

export interface DialogRequest {
  id: number;
  title: string;
  message: string;
  detail?: string;
  buttons: DialogButton<string>[];
  /** Value returned when the dialog is dismissed with Escape. */
  cancelValue: string;
  /** A text box; its value goes to `resolve` with the button pressed. */
  input?: { value: string; placeholder?: string; validate?: (v: string) => string | null };
  resolve: (value: string, text?: string) => void;
}

interface UiState {
  overlay: Overlay;
  toasts: ToastData[];
  dialogs: DialogRequest[];
  /** Pending chord prefix to show in the status bar, e.g. "Ctrl+K". */
  chord: string | null;
}

export const useUi = create<UiState>(() => ({ overlay: "none", toasts: [], dialogs: [], chord: null }));

export function openOverlay(overlay: Overlay): void {
  useUi.setState({ overlay });
}

export function closeOverlay(): void {
  useUi.setState({ overlay: "none" });
}

let toastId = 0;

export function toast(tone: ToastData["tone"], message: string, detail?: string, timeoutMs = tone === "danger" ? 9000 : 4500): void {
  const id = ++toastId;
  useUi.setState((s) => ({ toasts: [...s.toasts.slice(-4), { id, tone, message, detail }] }));
  if (timeoutMs > 0) setTimeout(() => dismissToast(id), timeoutMs);
}

export function dismissToast(id: number): void {
  useUi.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

/** Report a failed operation to the user. Never fails silently. */
export function reportError(action: string, err: unknown): void {
  const e = AppError.from(err);
  console.error(`${action}:`, e);
  toast("danger", action, e.message);
}

let dialogId = 0;

/** Ask the user to choose between buttons. Resolves with the chosen value. */
export function ask<V extends string>(opts: {
  title: string;
  message: string;
  detail?: string;
  buttons: DialogButton<V>[];
  cancelValue: V;
}): Promise<V> {
  return new Promise((resolve) => {
    const id = ++dialogId;
    const req: DialogRequest = {
      id,
      ...opts,
      resolve: (v) => {
        useUi.setState((s) => ({ dialogs: s.dialogs.filter((d) => d.id !== id) }));
        resolve(v as V);
      },
    };
    useUi.setState((s) => ({ dialogs: [...s.dialogs, req] }));
  });
}

/** Ask for a line of text. Resolves with the text, or null if cancelled. */
export function promptText(opts: {
  title: string;
  message: string;
  value?: string;
  placeholder?: string;
  okLabel?: string;
  /** Returns an error message for text that cannot be accepted. */
  validate?: (v: string) => string | null;
}): Promise<string | null> {
  return new Promise((resolve) => {
    const id = ++dialogId;
    const req: DialogRequest = {
      id,
      title: opts.title,
      message: opts.message,
      buttons: [
        { value: "ok", label: opts.okLabel ?? "OK", variant: "primary" },
        { value: "cancel", label: "Cancel", variant: "ghost" },
      ],
      cancelValue: "cancel",
      input: { value: opts.value ?? "", placeholder: opts.placeholder, validate: opts.validate },
      resolve: (v, text) => {
        useUi.setState((s) => ({ dialogs: s.dialogs.filter((d) => d.id !== id) }));
        resolve(v === "ok" ? (text ?? "") : null);
      },
    };
    useUi.setState((s) => ({ dialogs: [...s.dialogs, req] }));
  });
}

export function isOverlayOpen(): boolean {
  const s = useUi.getState();
  return s.overlay !== "none" || s.dialogs.length > 0;
}
