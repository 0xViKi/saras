import { VSCODE_BINDINGS } from "./defaults";
import { normalizeBinding, type Platform } from "./keys";
import type { Keybinding } from "./resolver";

export type KeyboardProfile = "vscode" | "vim" | "emacs";

const E = "editorFocus";

/**
 * Emacs keys. Editing keys apply in the editor text only; outside it the
 * VS Code keys underneath still work (so Ctrl+P opens Go to File from the
 * explorer). All `C-x` chords are application bindings, resolved in one
 * place.
 */
export const EMACS_BINDINGS: readonly Keybinding[] = [
  // Movement (extends the region while the mark is set)
  { key: "ctrl+f", command: "emacs.forwardChar", when: E },
  { key: "ctrl+b", command: "emacs.backwardChar", when: E },
  { key: "ctrl+n", command: "emacs.nextLine", when: E },
  { key: "ctrl+p", command: "emacs.previousLine", when: E },
  { key: "ctrl+a", command: "emacs.beginningOfLine", when: E },
  { key: "ctrl+e", command: "emacs.endOfLine", when: E },
  { key: "alt+f", command: "emacs.forwardWord", when: E },
  { key: "alt+b", command: "emacs.backwardWord", when: E },
  { key: "ctrl+v", command: "emacs.scrollUp", when: E },
  { key: "alt+v", command: "emacs.scrollDown", when: E },
  { key: "alt+shift+,", command: "emacs.beginningOfBuffer", when: E },
  { key: "alt+shift+.", command: "emacs.endOfBuffer", when: E },
  { key: "ctrl+l", command: "emacs.recenter", when: E },
  // Killing and yanking
  { key: "ctrl+d", command: "emacs.deleteChar", when: E },
  { key: "ctrl+k", command: "emacs.killLine", when: E },
  { key: "ctrl+w", command: "emacs.killRegion", when: E },
  { key: "alt+d", command: "emacs.killWord", when: E },
  { key: "alt+backspace", command: "emacs.backwardKillWord", when: E },
  { key: "alt+w", command: "emacs.copyRegion", when: E },
  { key: "ctrl+y", command: "emacs.yank", when: E },
  { key: "alt+y", command: "emacs.yankPop", when: E },
  // Mark
  { key: "ctrl+space", command: "emacs.setMark", when: E },
  { key: "ctrl+x ctrl+x", command: "emacs.exchangePointAndMark", when: E },
  { key: "ctrl+x h", command: "emacs.markWholeBuffer", when: E },
  { key: "ctrl+g", command: "emacs.keyboardQuit", when: E },
  // Editing
  { key: "ctrl+t", command: "emacs.transposeChars", when: E },
  { key: "ctrl+o", command: "emacs.openLine", when: E },
  { key: "ctrl+j", command: "emacs.newlineAndIndent", when: E },
  { key: "alt+u", command: "emacs.upcaseWord", when: E },
  { key: "alt+l", command: "emacs.downcaseWord", when: E },
  { key: "alt+c", command: "emacs.capitalizeWord", when: E },
  { key: "ctrl+/", command: "editor.undo", when: E },
  { key: "ctrl+shift+-", command: "editor.undo", when: E },
  { key: "ctrl+x u", command: "editor.undo", when: E },
  { key: "ctrl+shift+/", command: "editor.redo", when: E },
  { key: "alt+;", command: "editor.toggleLineComment", when: E },
  // Search
  { key: "ctrl+s", command: "emacs.isearchForward", when: `${E} || findWidgetFocus` },
  { key: "ctrl+r", command: "emacs.isearchBackward", when: `${E} || findWidgetFocus` },
  { key: "alt+shift+5", command: "editor.replace", when: E },
  { key: "alt+g g", command: "editor.goToLine" },
  { key: "alt+g alt+g", command: "editor.goToLine" },
  // Files, buffers and windows
  { key: "ctrl+x ctrl+s", command: "file.save" },
  { key: "ctrl+x s", command: "file.saveAll" },
  { key: "ctrl+x ctrl+w", command: "file.saveAs" },
  { key: "ctrl+x ctrl+f", command: "file.open" },
  { key: "ctrl+x b", command: "workbench.quickOpen" },
  { key: "ctrl+x k", command: "editor.close" },
  { key: "ctrl+x 2", command: "editor.splitDown" },
  { key: "ctrl+x 3", command: "editor.splitRight" },
  { key: "ctrl+x o", command: "editor.focusNextGroup" },
  { key: "ctrl+x 0", command: "editor.closeGroup" },
  { key: "ctrl+x 1", command: "editor.closeOtherGroups" },
  { key: "ctrl+x d", command: "workbench.showExplorer" },
  { key: "alt+x", command: "workbench.commandPalette" },
];

/**
 * Ctrl keys Vim uses in the editor (scrolling, Ctrl+V block selection,
 * Ctrl+R redo, Ctrl+O/I jumps, Ctrl+A/X increment...). With the Vim
 * profile they go to Vim while the editor text has focus.
 */
export const VIM_CTRL_KEYS: readonly string[] = [
  "ctrl+a", "ctrl+b", "ctrl+d", "ctrl+e", "ctrl+f", "ctrl+h", "ctrl+i", "ctrl+o",
  "ctrl+r", "ctrl+t", "ctrl+u", "ctrl+v", "ctrl+w", "ctrl+x", "ctrl+y", "ctrl+[",
];

/** Add "and the editor text is not focused" to a when clause. */
function outsideEditor(when: string | undefined): string {
  if (!when) return `!${E}`;
  return when
    .split("||")
    .map((alt) => `${alt.trim()} && !${E}`)
    .join(" || ");
}

export interface ProfileOptions {
  /** Vim profile: give Vim's Ctrl keys to the editor (default true). */
  vimCtrlKeys?: boolean;
}

/** Default bindings of a keyboard profile. */
export function profileBindings(profile: KeyboardProfile, platform: Platform, opts: ProfileOptions = {}): Keybinding[] {
  if (profile === "emacs") return [...VSCODE_BINDINGS, ...EMACS_BINDINGS];
  if (profile === "vim" && opts.vimCtrlKeys !== false) {
    const reserved = new Set(VIM_CTRL_KEYS.map((k) => normalizeBinding(k, platform)));
    return VSCODE_BINDINGS.map((b) => {
      let first: string;
      try {
        first = normalizeBinding(b.key, platform).split(" ")[0]!;
      } catch {
        return b;
      }
      return reserved.has(first) ? { ...b, when: outsideEditor(b.when) } : b;
    });
  }
  return [...VSCODE_BINDINGS];
}
