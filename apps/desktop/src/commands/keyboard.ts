import { formatBinding, KeybindingResolver, VSCODE_BINDINGS } from "@saras/keybindings";
import { platform } from "../lib/platform";
import { isOverlayOpen, useUi } from "../state/ui";
import { useLayout } from "../state/layout";
import { runCommand } from "./registry";

let resolver: KeybindingResolver | null = null;

function getResolver(): KeybindingResolver {
  resolver ??= new KeybindingResolver(VSCODE_BINDINGS, platform());
  return resolver;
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
    inputFocus: active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement,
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
    if (e.defaultPrevented || e.isComposing) return;
    if (isOverlayOpen()) return;
    const ctx = context();
    // Plain keys typed into text fields belong to the field.
    if (ctx.inputFocus && !e.ctrlKey && !e.metaKey && !e.altKey && !/^F\d+$/.test(e.key)) return;
    const r = getResolver();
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
