/**
 * Integrated terminal. Each pane owns an xterm.js instance (kept outside
 * React, like editor states) attached to a native PTY session. React state
 * holds only the tab/pane structure and status.
 */
import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { Terminal, type ITheme } from "@xterm/xterm";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import type { ShellProfile } from "@saras/shared-types";
import type { Theme } from "@saras/themes";
import { create } from "zustand";
import { ipc } from "../ipc/client";
import { getSetting, useSettings } from "../settings/store";
import { activeTheme } from "../theme";
import { useLayout } from "./layout";
import { reportError, toast } from "./ui";
import { useWorkspace } from "./workspace";

export type PaneStatus = "starting" | "running" | "exited" | "failed";

export interface TerminalPane {
  key: string;
  /** Native session id once started. */
  sessionId: number | null;
  name: string;
  cwd: string | null;
  status: PaneStatus;
  exitCode: number | null;
}

export interface TerminalTab {
  id: string;
  panes: TerminalPane[];
  activePane: string;
}

interface TerminalState {
  tabs: TerminalTab[];
  activeTab: string | null;
  shells: ShellProfile[] | null;
}

export const useTerminals = create<TerminalState>(() => ({ tabs: [], activeTab: null, shells: null }));

interface Instance {
  term: Terminal;
  fit: FitAddon;
  /** Persistent host element; moved into whatever React container shows it. */
  element: HTMLDivElement;
  opened: boolean;
  pendingInput: string;
  resizeTimer: ReturnType<typeof setTimeout> | null;
}

const instances = new Map<string, Instance>();
let seq = 0;

/* ------------------------------------------------------------------ */
/* Appearance                                                          */
/* ------------------------------------------------------------------ */

const ANSI_DARK = {
  black: "#1d2026", red: "#f07178", green: "#a6d189", yellow: "#e5c890", blue: "#82aaff", magenta: "#c792ea", cyan: "#89ddff", white: "#d0d4dc",
  brightBlack: "#6b7280", brightRed: "#ff8b92", brightGreen: "#c3e88d", brightYellow: "#ffcb6b", brightBlue: "#9cc4ff", brightMagenta: "#ddb6f2", brightCyan: "#a6e8ff", brightWhite: "#ffffff",
};
const ANSI_LIGHT = {
  black: "#1f2328", red: "#c4314b", green: "#1a7f37", yellow: "#9a6700", blue: "#0b5cd5", magenta: "#8250df", cyan: "#0e7490", white: "#6e7781",
  brightBlack: "#57606a", brightRed: "#d1242f", brightGreen: "#2da44e", brightYellow: "#bf8700", brightBlue: "#218bff", brightMagenta: "#a475f9", brightCyan: "#0891b2", brightWhite: "#8c959f",
};

export function terminalTheme(theme: Theme = activeTheme()): ITheme {
  return {
    ...(theme.kind === "dark" ? ANSI_DARK : ANSI_LIGHT),
    background: theme.editor.background,
    foreground: theme.editor.foreground,
    cursor: theme.editor.cursor,
    cursorAccent: theme.editor.background,
    selectionBackground: theme.editor.selection,
    selectionInactiveBackground: theme.editor.selectionInactive,
    scrollbarSliderBackground: theme.ui.scrollbar,
  };
}

function terminalOptions() {
  const s = useSettings.getState().settings;
  return {
    fontFamily: s["terminal.fontFamily"] || s["editor.fontFamily"],
    fontSize: s["terminal.fontSize"] || s["editor.fontSize"],
    scrollback: s["terminal.scrollback"],
    cursorStyle: s["terminal.cursorStyle"] as "block" | "bar" | "underline",
    cursorBlink: s["terminal.cursorBlink"],
    theme: terminalTheme(),
  };
}

/** Re-apply appearance settings and the theme to every terminal. */
export function refreshTerminalAppearance(): void {
  const opts = terminalOptions();
  for (const inst of instances.values()) {
    Object.assign(inst.term.options, opts);
    if (inst.opened) fitSoon(inst);
  }
}

/* ------------------------------------------------------------------ */
/* Shells                                                              */
/* ------------------------------------------------------------------ */

export async function loadShells(): Promise<ShellProfile[]> {
  const cached = useTerminals.getState().shells;
  if (cached) return cached;
  const shells = await ipc.listShells();
  useTerminals.setState({ shells });
  return shells;
}

/** Split an argument string, honouring double and single quotes. */
export function splitArgs(raw: string): string[] {
  const out: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  for (const m of raw.matchAll(re)) out.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : (m[2] ?? m[3]!));
  return out;
}

/* ------------------------------------------------------------------ */
/* Panes                                                               */
/* ------------------------------------------------------------------ */

function patchPane(key: string, patch: Partial<TerminalPane>): void {
  useTerminals.setState((s) => ({
    tabs: s.tabs.map((t) => ({ ...t, panes: t.panes.map((p) => (p.key === key ? { ...p, ...patch } : p)) })),
  }));
}

export function findPane(key: string): { tab: TerminalTab; pane: TerminalPane } | null {
  for (const tab of useTerminals.getState().tabs) {
    const pane = tab.panes.find((p) => p.key === key);
    if (pane) return { tab, pane };
  }
  return null;
}

export function activePane(): TerminalPane | null {
  const s = useTerminals.getState();
  const tab = s.tabs.find((t) => t.id === s.activeTab);
  return tab?.panes.find((p) => p.key === tab.activePane) ?? null;
}

function createInstance(key: string): Instance {
  const term = new Terminal({ ...terminalOptions(), allowProposedApi: true, convertEol: false });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = "11";
  const element = document.createElement("div");
  element.className = "terminal-pane__xterm";
  element.dataset.terminal = key;
  const inst: Instance = { term, fit, element, opened: false, pendingInput: "", resizeTimer: null };
  term.onData((data) => {
    const pane = findPane(key)?.pane;
    if (!pane) return;
    if (pane.status === "starting") {
      inst.pendingInput += data;
      return;
    }
    if (pane.status !== "running" || pane.sessionId === null) return;
    ipc.terminalWrite(pane.sessionId, data).catch(() => undefined);
  });
  term.onResize(({ cols, rows }) => {
    const id = findPane(key)?.pane.sessionId;
    if (id === null || id === undefined) return;
    if (inst.resizeTimer) clearTimeout(inst.resizeTimer);
    inst.resizeTimer = setTimeout(() => ipc.terminalResize(id, cols, rows).catch(() => undefined), 40);
  });
  term.onSelectionChange(() => {
    if (!getSetting("terminal.copyOnSelection")) return;
    const text = term.getSelection();
    if (text) void writeText(text).catch(() => undefined);
  });
  instances.set(key, inst);
  return inst;
}

function fitSoon(inst: Instance): void {
  requestAnimationFrame(() => {
    if (!inst.element.isConnected || inst.element.clientWidth === 0) return;
    try {
      inst.fit.fit();
    } catch {
      /* not measurable yet */
    }
  });
}

/** Show a pane's terminal inside `container` (called by the React view). */
export function attachTerminal(key: string, container: HTMLElement): () => void {
  const inst = instances.get(key);
  if (!inst) return () => undefined;
  container.appendChild(inst.element);
  if (!inst.opened) {
    inst.term.open(inst.element);
    inst.opened = true;
  }
  fitSoon(inst);
  const ro = new ResizeObserver(() => fitSoon(inst));
  ro.observe(container);
  return () => {
    ro.disconnect();
    if (inst.element.parentElement === container) container.removeChild(inst.element);
  };
}

export function focusTerminal(key?: string): void {
  const k = key ?? activePane()?.key;
  if (k) instances.get(k)?.term.focus();
}

interface NewTerminalOptions {
  cwd?: string | null;
  shell?: string;
  /** Add to the active tab as a split instead of a new tab. */
  split?: boolean;
}

/** The folder a new terminal starts in: the open folder, if any. */
function defaultCwd(): string | null {
  return useWorkspace.getState().root;
}

export async function newTerminal(opts: NewTerminalOptions = {}): Promise<void> {
  const key = `term-${++seq}`;
  const cwd = opts.cwd === undefined ? defaultCwd() : opts.cwd;
  const pane: TerminalPane = { key, sessionId: null, name: "Terminal", cwd, status: "starting", exitCode: null };
  useTerminals.setState((s) => {
    const current = s.tabs.find((t) => t.id === s.activeTab);
    if (opts.split && current) {
      return {
        tabs: s.tabs.map((t) => (t.id === current.id ? { ...t, panes: [...t.panes, pane], activePane: key } : t)),
      };
    }
    const tab: TerminalTab = { id: `tab-${key}`, panes: [pane], activePane: key };
    return { tabs: [...s.tabs, tab], activeTab: tab.id };
  });
  useLayout.setState({ panelVisible: true, panelView: "terminal", zen: false });
  const inst = createInstance(key);

  const custom = getSetting("terminal.customShellPath").trim();
  const shell = opts.shell ?? (getSetting("terminal.defaultShell").trim() || undefined);
  try {
    const info = await ipc.terminalSpawn(
      {
        shell: custom && !opts.shell ? null : (shell ?? null),
        program: custom && !opts.shell ? custom : null,
        args: custom && !opts.shell ? splitArgs(getSetting("terminal.customShellArgs")) : null,
        cwd,
        cols: inst.term.cols,
        rows: inst.term.rows,
      },
      (e) => {
        if (e.kind === "data") inst.term.write(e.data);
        else onExit(key, e.exit.code);
      },
    );
    if (!findPane(key)) {
      // Closed while starting.
      void ipc.terminalKill(info.id).catch(() => undefined);
      return;
    }
    patchPane(key, { sessionId: info.id, name: info.name, cwd: info.cwd, status: "running" });
    if (inst.pendingInput) void ipc.terminalWrite(info.id, inst.pendingInput).catch(() => undefined);
    inst.pendingInput = "";
    void ipc.terminalResize(info.id, inst.term.cols, inst.term.rows).catch(() => undefined);
    requestAnimationFrame(() => focusTerminal(key));
  } catch (err) {
    patchPane(key, { status: "failed" });
    const message = err instanceof Error ? err.message : String(err);
    inst.term.write(`\x1b[31mThe terminal could not start: ${message}\x1b[0m\r\n`);
    reportError("The terminal could not start", err);
  }
}

function onExit(key: string, code: number | null): void {
  const found = findPane(key);
  if (!found) return;
  patchPane(key, { status: "exited", exitCode: code, sessionId: null });
  if (code === 0 && getSetting("terminal.closeOnExit")) {
    closePane(key, false);
    return;
  }
  const inst = instances.get(key);
  inst?.term.write(
    `\r\n\x1b[2m[The shell exited${code === null ? "" : ` with code ${code}`}. Close this terminal or open a new one.]\x1b[0m\r\n`,
  );
}

/** Close a pane, stopping its shell. */
export function closePane(key: string, kill = true): void {
  const found = findPane(key);
  if (!found) return;
  if (kill && found.pane.sessionId !== null) void ipc.terminalKill(found.pane.sessionId).catch(() => undefined);
  const inst = instances.get(key);
  if (inst) {
    inst.term.dispose();
    inst.element.remove();
    instances.delete(key);
  }
  useTerminals.setState((s) => {
    const tabs = s.tabs
      .map((t) => {
        if (t.id !== found.tab.id) return t;
        const panes = t.panes.filter((p) => p.key !== key);
        const idx = t.panes.findIndex((p) => p.key === key);
        const activePane = t.activePane === key ? (panes[Math.max(0, idx - 1)]?.key ?? "") : t.activePane;
        return { ...t, panes, activePane };
      })
      .filter((t) => t.panes.length > 0);
    let activeTab = s.activeTab;
    if (!tabs.some((t) => t.id === activeTab)) {
      const idx = s.tabs.findIndex((t) => t.id === found.tab.id);
      activeTab = tabs[Math.min(idx, tabs.length - 1)]?.id ?? null;
    }
    return { tabs, activeTab };
  });
  if (useTerminals.getState().tabs.length === 0 && useLayout.getState().panelView === "terminal") {
    useLayout.setState({ panelVisible: false });
  } else {
    requestAnimationFrame(() => focusTerminal());
  }
}

export function closeTab(tabId: string): void {
  const tab = useTerminals.getState().tabs.find((t) => t.id === tabId);
  for (const p of tab?.panes ?? []) closePane(p.key);
}

export function killActiveTerminal(): void {
  const s = useTerminals.getState();
  if (s.activeTab) closeTab(s.activeTab);
}

export function selectTab(tabId: string): void {
  useTerminals.setState({ activeTab: tabId });
  requestAnimationFrame(() => focusTerminal());
}

export function selectPane(key: string): void {
  const found = findPane(key);
  if (!found) return;
  useTerminals.setState((s) => ({
    activeTab: found.tab.id,
    tabs: s.tabs.map((t) => (t.id === found.tab.id ? { ...t, activePane: key } : t)),
  }));
}

export function cycleTerminal(delta: number): void {
  const s = useTerminals.getState();
  if (s.tabs.length < 2) return;
  const idx = s.tabs.findIndex((t) => t.id === s.activeTab);
  selectTab(s.tabs[(idx + delta + s.tabs.length) % s.tabs.length]!.id);
}

/** Show the panel: focus the terminal, creating one if there is none. */
export async function toggleTerminal(): Promise<void> {
  const layout = useLayout.getState();
  const focused = !!document.activeElement?.closest(".terminal-pane");
  if (layout.panelVisible && layout.panelView === "terminal" && focused) {
    useLayout.setState({ panelVisible: false });
    return;
  }
  useLayout.setState({ panelVisible: true, panelView: "terminal", zen: false });
  if (useTerminals.getState().tabs.length === 0) await newTerminal();
  else requestAnimationFrame(() => focusTerminal());
}

export function clearTerminal(): void {
  const pane = activePane();
  if (pane) instances.get(pane.key)?.term.clear();
}

export async function copyTerminalSelection(): Promise<void> {
  const pane = activePane();
  const text = pane ? instances.get(pane.key)?.term.getSelection() : "";
  if (text) await writeText(text);
}

export async function pasteIntoTerminal(): Promise<void> {
  const pane = activePane();
  if (!pane) return;
  try {
    const text = await readText();
    // xterm adds bracketed-paste markers when the shell asked for them.
    if (text) instances.get(pane.key)?.term.paste(text);
  } catch {
    toast("warning", "Nothing to paste", "The clipboard has no text.");
  }
}

export function selectAllInTerminal(): void {
  const pane = activePane();
  if (pane) instances.get(pane.key)?.term.selectAll();
}

/** Run text in the active terminal (an explicit user action). */
export async function runInTerminal(text: string): Promise<void> {
  if (!activePane() || activePane()?.status === "exited" || activePane()?.status === "failed") await newTerminal();
  const pane = activePane();
  if (!pane) return;
  const inst = instances.get(pane.key);
  inst?.term.paste(text.endsWith("\n") ? text : `${text}\n`);
  focusTerminal(pane.key);
}

/** Text of the active terminal for AI context: the selection, or else the
 *  last `maxLines` lines of its buffer. Null when there is no terminal. */
export function terminalContext(maxLines = 200): { text: string; selection: boolean; name: string } | null {
  const pane = activePane();
  const inst = pane ? instances.get(pane.key) : undefined;
  if (!pane || !inst) return null;
  const sel = inst.term.getSelection();
  if (sel.trim()) return { text: sel, selection: true, name: pane.name };
  const buf = inst.term.buffer.active;
  const lines: string[] = [];
  const end = buf.length;
  for (let i = Math.max(0, end - maxLines); i < end; i++) lines.push(buf.getLine(i)?.translateToString(true) ?? "");
  while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
  return { text: lines.join("\n"), selection: false, name: pane.name };
}

/** Stop every shell (on window close). */
export function killAllTerminals(): void {
  for (const tab of useTerminals.getState().tabs) for (const p of tab.panes) if (p.sessionId !== null) void ipc.terminalKill(p.sessionId).catch(() => undefined);
}

export function runningTerminalCount(): number {
  return useTerminals.getState().tabs.reduce((n, t) => n + t.panes.filter((p) => p.status === "running").length, 0);
}

/** Text currently in a terminal's buffer (for tests and "copy all"). */
export function terminalText(key: string): string {
  const inst = instances.get(key);
  if (!inst) return "";
  const buf = inst.term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < buf.length; i++) lines.push(buf.getLine(i)?.translateToString(true) ?? "");
  return lines.join("\n").replace(/\n+$/, "");
}

// The theme module announces every theme application (settings or system
// colour scheme); terminal options follow it.
if (typeof window !== "undefined") window.addEventListener("saras:theme-applied", () => refreshTerminalAppearance());
