/**
 * Vim emulation through @replit/codemirror-vim: normal, insert, visual
 * (character, line, block) and replace modes, operators, motions, text
 * objects, registers, macros, marks, `/` and `?` search, `.` repeat and the
 * `:` command line. The plugin's status panel at the bottom of each editor
 * shows the mode and pending keys.
 *
 * Saras adds Ex commands that act on the application (`:w`, `:q`, `:e`,
 * splits and buffers) through a host the application provides.
 */
import { getCM, Vim, vim } from "@replit/codemirror-vim";
import { type Extension } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";

export type VimMode = "NORMAL" | "INSERT" | "VISUAL" | "VISUAL LINE" | "VISUAL BLOCK" | "REPLACE";

export interface VimHost {
  /** Run an application command by id; resolves when it finished. */
  command(id: string): Promise<unknown> | void;
  /** `:e path` (relative to the workspace) or `:e` with no argument. */
  edit(path: string | null): void;
  /** The mode of an editor changed. */
  modeChanged(view: EditorView, mode: VimMode): void;
}

let host: VimHost | null = null;
let exDefined = false;

/** Ex commands that map to application commands, with their abbreviation. */
const EX_COMMANDS: readonly [name: string, prefix: string, commands: string[]][] = [
  ["write", "w", ["file.save"]],
  ["wall", "wa", ["file.saveAll"]],
  ["quit", "q", ["editor.close"]],
  ["wq", "wq", ["file.save", "editor.close"]],
  ["xit", "x", ["file.save", "editor.close"]],
  ["qall", "qa", ["editor.closeAll"]],
  ["split", "sp", ["editor.splitDown"]],
  ["vsplit", "vs", ["editor.splitRight"]],
  ["new", "new", ["file.new"]],
  ["bnext", "bn", ["editor.nextTab"]],
  ["bprevious", "bp", ["editor.previousTab"]],
  ["bdelete", "bd", ["editor.close"]],
  ["only", "on", ["editor.closeOtherGroups"]],
];

function defineExCommands(): void {
  if (exDefined) return;
  exDefined = true;
  for (const [name, prefix, commands] of EX_COMMANDS) {
    Vim.defineEx(name, prefix, () => {
      void (async () => {
        for (const id of commands) await host?.command(id);
      })();
    });
  }
  Vim.defineEx("edit", "e", (_cm, params) => {
    const arg = params.args?.join(" ").trim();
    host?.edit(arg ? arg : null);
  });
}

/** Connect Vim's Ex commands and mode changes to the application. */
export function configureVim(h: VimHost): void {
  host = h;
  defineExCommands();
}

function modeName(e: { mode: string; subMode?: string }): VimMode {
  if (e.mode === "visual") {
    return e.subMode === "linewise" ? "VISUAL LINE" : e.subMode === "blockwise" ? "VISUAL BLOCK" : "VISUAL";
  }
  if (e.mode === "insert") return "INSERT";
  if (e.mode === "replace") return "REPLACE";
  return "NORMAL";
}

/** Reports mode changes of one editor to the host. */
const modeReporter = ViewPlugin.fromClass(
  class {
    constructor(view: EditorView) {
      // The Vim plugin attaches its adapter in its own constructor, which
      // runs first; defer anyway in case extension order changes.
      queueMicrotask(() => {
        const cm = getCM(view);
        if (!cm) return;
        cm.on("vim-mode-change", (e: { mode: string; subMode?: string }) => host?.modeChanged(view, modeName(e)));
        host?.modeChanged(view, "NORMAL");
      });
    }
  },
);

/** The editor part of the Vim keyboard profile. */
export function vimProfile(): Extension {
  defineExCommands();
  return [vim({ status: true }), modeReporter];
}

export { getCM, Vim };
