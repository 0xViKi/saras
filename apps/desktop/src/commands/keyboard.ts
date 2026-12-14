import { formatBinding, KeybindingResolver, profileBindings, type Keybinding, type KeyboardProfile } from "@saras/keybindings";
import { platform } from "../lib/platform";
import { getSetting, useSettings } from "../settings/store";
import { useKeybindings } from "../state/keybindings";
import { isOverlayOpen, useUi } from "../state/ui";
import { useLayout } from "../state/layout";
import { runCommand } from "./registry";
import { viewerOwnsKey } from "../components/viewers/LargeFileView";

let resolver: KeybindingResolver | null = null;
let terminalResolver: KeybindingResolver | null = null;

/**
 * While a terminal has focus, keys belong to the shell (Ctrl+W, Ctrl+K,
 * Ctrl+P... all mean something there). Only these commands keep their
 * shortcuts.
 */
const TERMINAL_COMMANDS = new Set([
  "workbench.commandPalette",
  "workbench.toggleTerminal",
  "workbench.newTerminal",
  "workbench.togglePanel",
  "workbench.toggleMaximizedPanel",
  "workbench.focusEditor",
]);

export function allowedInTerminal(command: string): boolean {
  return command.startsWith("terminal.") || TERMINAL_COMMANDS.has(command);
}

/** The active profile's default bindings. */
export function defaultBindings(): Keybinding[] {
  return profileBindings(getSetting("keyboard.profile") as KeyboardProfile, platform(), {
    vimCtrlKeys: getSetting("keyboard.vimCtrlKeys"),
  });
}

function allBindings(): Keybinding[] {
  return [...defaultBindings(), ...useKeybindings.getState().user];
}

function getResolver(): KeybindingResolver {
  resolver ??= new KeybindingResolver(allBindings(), platform());
  return resolver;
}

function getTerminalResolver(): KeybindingResolver {
  terminalResolver ??= new KeybindingResolver(
    allBindings().filter((b) => b.command.startsWith("-") || allowedInTerminal(b.command)),
    platform(),
  );
  return terminalResolver;
}

/** Rebuild the resolver after the profile or user bindings changed. */
function invalidate(): void {
  resolver = null;
  terminalResolver = null;
  useUi.setState({ chord: null });
}

useKeybindings.subscribe((s, prev) => {
  if (s.user !== prev.user) invalidate();
});
useSettings.subscribe((s, prev) => {
  if (
    s.settings["keyboard.profile"] !== prev.settings["keyboard.profile"] ||
    s.settings["keyboard.vimCtrlKeys"] !== prev.settings["keyboard.vimCtrlKeys"]
  ) {
    invalidate();
  }
});

/** Pause global shortcuts (while recording a key in the keybinding editor). */
let suspended = false;
export function suspendShortcuts(on: boolean): void {
  suspended = on;
  getResolver().reset();
}

/** Display string for the first key bound to a command, if any. */
export function shortcutFor(command: string): string | undefined {
  const key = getResolver().keysFor(command)[0];
  return key ? formatBinding(key, platform()) : undefined;
}

function context(): Record<string, boolean> {
  const active = document.activeElement;
  return {
    explorerFocus: !!active?.closest("[data-focus-zone='explorer']"),
    // The text area only: the find panel and other editor panels are not
    // "the editor" for editing shortcuts such as Alt+Up.
    editorFocus: !!active?.closest(".cm-content"),
    findWidgetFocus: !!active?.closest(".cm-saras-find"),
    searchFocus: !!active?.closest("[data-focus-zone='search']"),
    terminalFocus: !!active?.closest(".terminal-pane"),
    // xterm.js takes input through a hidden textarea; that is not a text field.
    inputFocus: (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) && !active.closest(".terminal-pane"),
    zenMode: useLayout.getState().zen,
  };
}

/**
 * Global shortcut handling. Runs in the capture phase so application
 * shortcuts work while the editor has focus; keys that are not bound fall
 * through to the editor untouched.
 */
export function installKeyboard(): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing || suspended) return;
    if (isOverlayOpen()) return;
    // The large-file and hex views handle their own editing keys.
    if (document.activeElement?.closest(".big-view") && viewerOwnsKey(e)) return;
    const ctx = context();
    // Plain keys typed into text fields belong to the field.
    if (ctx.inputFocus && !e.ctrlKey && !e.metaKey && !e.altKey && !/^F\d+$/.test(e.key)) return;
    const r = ctx.terminalFocus ? getTerminalResolver() : getResolver();
    const result = r.handle(e, ctx);
    if (result.kind === "none") {
      if (useUi.getState().chord) useUi.setState({ chord: null });
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (result.kind === "pending") {
      useUi.setState({ chord: formatBinding(result.prefix, platform()) });
      return;
    }
    useUi.setState({ chord: null });
    void runCommand(result.command);
  };
  window.addEventListener("keydown", onKey, true);
  return () => window.removeEventListener("keydown", onKey, true);
}
