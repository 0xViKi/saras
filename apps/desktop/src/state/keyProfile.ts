/**
 * Applies the editor part of the keyboard profile (Vim emulation, the Emacs
 * mark) to every buffer, and connects Vim's Ex commands and modes to the
 * application. The application part (shortcuts) is in commands/keyboard.ts.
 */
import { create } from "zustand";
import { configureVim, emacsProfile, vimProfile, type EditorView, type Extension, type VimMode } from "@saras/editor";
import { allDocIds, openFile, setBufferKeyProfile, useDocs } from "../documents";
import { runCommand } from "../commands/registry";
import { getSetting, useSettings } from "../settings/store";
import { registry } from "./docRegistry";
import { useWorkspace } from "./workspace";
import { join } from "../lib/paths";
import { openOverlay, toast } from "./ui";

/** Vim mode of the focused editor, for the status bar; null outside Vim. */
export const useVimMode = create<{ mode: VimMode | null }>(() => ({ mode: null }));

const modes = new WeakMap<EditorView, VimMode>();

function publishMode(): void {
  if (getSetting("keyboard.profile") !== "vim") {
    useVimMode.setState({ mode: null });
    return;
  }
  const view = registry.activeView();
  useVimMode.setState({ mode: (view && modes.get(view)) ?? "NORMAL" });
}

configureVim({
  command: (id) => runCommand(id),
  edit: (path) => {
    if (!path) {
      openOverlay("quickOpen");
      return;
    }
    const root = useWorkspace.getState().root;
    const absolute = /^([a-zA-Z]:[\\/]|[\\/])/.test(path);
    if (!absolute && !root) {
      toast("warning", "Open a folder to use :e with a relative path.");
      return;
    }
    void openFile(absolute ? path : join(root!, path));
  },
  modeChanged: (view, mode) => {
    modes.set(view, mode);
    if (view === registry.activeView()) publishMode();
  },
});

function editorProfile(profile: string): Extension {
  if (profile === "vim") return vimProfile();
  if (profile === "emacs") return emacsProfile();
  return [];
}

let applied: string | null = null;

/** Install the profile in existing and future buffers. */
export function applyKeyProfile(): void {
  const profile = getSetting("keyboard.profile");
  if (profile === applied) return;
  applied = profile;
  setBufferKeyProfile(editorProfile(profile), allDocIds());
  publishMode();
}

useSettings.subscribe((s, prev) => {
  if (s.settings["keyboard.profile"] !== prev.settings["keyboard.profile"]) applyKeyProfile();
});
useDocs.subscribe((s, prev) => {
  if (s.activeGroupId !== prev.activeGroupId || s.activeId !== prev.activeId) queueMicrotask(publishMode);
});
