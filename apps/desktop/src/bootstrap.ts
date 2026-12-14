/**
 * Application start-up and window lifecycle wiring. Kept out of React so
 * the order of steps is explicit.
 */
import { runningTerminalCount } from "./state/terminal";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { installKeyboard } from "./commands/keyboard";
import { installGit, onGitFsChanges, refreshSoon } from "./state/git";
import { installGitGutter } from "./state/gitGutter";
import { installLsp } from "./lsp/manager";
import { addHostExtension } from "./documents/buffers";
import { installToolSource } from "./tools/source";
import { loadSnippets } from "./tools/snippets";
import { loadAiConfig } from "./ai/config";
import { loadHistory } from "./ai/chat";
import { userSnippetExtension } from "./tools/snippetSource";
import { registerAppCommands } from "./commands/appCommands";
import { contentPainted, enablePerf, perfMark } from "./perf";
import type { StartupPaths } from "@saras/shared-types";
import {
  checkDocsOnDisk,
  docTitle,
  flushAllRecovery,
  handleDiskChanges,
  openFile,
  saveAll,
  saveDoc,
  useDocs,
} from "./documents";
import { ipc } from "./ipc/client";
import { onOpenPaths, onWorkspaceChanged } from "./ipc/events";
import { setPlatformFromOs } from "./lib/platform";
import { initSettings, flushSettings, getSetting } from "./settings/store";
import { useLayout } from "./state/layout";
import { restoreSession, saveSessionNow, watchSession } from "./state/session";
import { ask, toast } from "./state/ui";
import { flushKeybindings, initKeybindings } from "./state/keybindings";
import { applyKeyProfile } from "./state/keyProfile";
import { handleTreeChanges, openGrantedFolder, refreshRecents, useWorkspace } from "./state/workspace";

/** Load settings first (so the first paint uses the right theme), then
 *  return a function that restores the session in the background. */
export async function bootstrap(): Promise<() => Promise<void>> {
  const boot = await ipc.bootstrap();
  enablePerf(boot.perf);
  setPlatformFromOs(boot.platform);
  const rejected = initSettings(boot.settings);
  const rejectedBindings = initKeybindings(boot.keybindings);
  applyKeyProfile();
  useWorkspace.setState({ recentFolders: boot.recentFolders, recentFiles: boot.recentFiles });
  registerAppCommands();
  installKeyboard();
  installGit();
  installGitGutter();
  installLsp();
  installToolSource();
  addHostExtension(userSnippetExtension);

  return async () => {
    if (rejected.length) toast("warning", "Some settings were invalid and were reset", rejected.join(", "));
    if (rejectedBindings.length) toast("warning", "Some keybindings were invalid and were ignored", rejectedBindings.join("\n"));
    void loadSnippets();
    void loadAiConfig();
    void loadHistory();
    await restoreSession(boot);
    const zoom = useLayout.getState().zoom;
    if (zoom !== 1) void getCurrentWebview().setZoom(zoom);
    watchSession();
    await wireWindow();
    // Files named on the command line open after the session, so the last
    // one is the active tab.
    const opened = await openStartupPaths(boot.startup);
    // Marks the end of start-up, for end-to-end tests and timing.
    document.body.dataset.ready = "true";
    performance.mark("saras:ready");
    perfMark("ready");
    if (opened) {
      await contentPainted();
      perfMark("files-painted");
    }
  };
}

/** Open the (already granted) command-line paths. Returns whether any file
 *  was opened (folders have no content to time). */
async function openStartupPaths(startup: StartupPaths): Promise<boolean> {
  for (const p of startup.paths) {
    if (p.isDirectory) await openGrantedFolder(p.path);
    else await openFile(p.path);
  }
  if (startup.paths.length) void refreshRecents();
  if (startup.refused.length) {
    toast(
      "warning",
      `Could not open ${startup.refused.length === 1 ? "a path" : `${startup.refused.length} paths`} from the command line`,
      startup.refused.map((r) => `${r.path}: ${r.reason}`).join("\n"),
    );
  }
  return startup.paths.some((p) => !p.isDirectory);
}

async function wireWindow(): Promise<void> {
  await onWorkspaceChanged((batch) => {
    handleTreeChanges(batch.paths, batch.rescan);
    handleDiskChanges(batch.paths, batch.rescan);
    onGitFsChanges(batch.paths, batch.rescan);
  });
  await onOpenPaths(async (paths) => {
    for (const p of paths) {
      if (p.isDirectory) await openGrantedFolder(p.path);
      else await openFile(p.path);
    }
    void refreshRecents();
  });

  const win = getCurrentWindow();

  // Files edited outside Saras while it was in the background.
  await win.onFocusChanged(({ payload: focused }) => {
    if (focused) {
      void checkDocsOnDisk();
      // Git may have been used outside Saras (and .git may be outside the
      // watched folder).
      refreshSoon();
    } else if (getSetting("files.autoSave") === "onFocusChange") {
      const { docs } = useDocs.getState();
      for (const d of Object.values(docs)) if (d.dirty && d.path && !d.conflict) void saveDoc(d.id, { quiet: true });
    }
  });

  await win.onCloseRequested(async (event) => {
    const terminals = runningTerminalCount();
    if (terminals > 0 && getSetting("terminal.confirmOnExit")) {
      const choice = await ask({
        title: "Running terminals",
        message: `${terminals} terminal${terminals > 1 ? "s are" : " is"} still running. Quitting stops ${terminals > 1 ? "them" : "it"} and any programs running in ${terminals > 1 ? "them" : "it"}.`,
        buttons: [
          { value: "quit", label: "Quit", variant: "danger" },
          { value: "cancel", label: "Cancel", variant: "ghost" },
        ],
        cancelValue: "cancel",
      });
      if (choice === "cancel") {
        event.preventDefault();
        return;
      }
    }
    // Large-file edits cannot be kept by hot exit, so they always prompt.
    const dirty = Object.values(useDocs.getState().docs).filter((d) => d.dirty && (!getSetting("files.hotExit") || d.status === "viewer"));
    if (dirty.length > 0) {
      const names = dirty.slice(0, 5).map(docTitle).join(", ") + (dirty.length > 5 ? "…" : "");
      const choice = await ask({
        title: "Unsaved changes",
        message: `Save changes to ${dirty.length} document${dirty.length > 1 ? "s" : ""} before quitting?`,
        detail: names,
        buttons: [
          { value: "save", label: "Save All", variant: "primary" },
          { value: "discard", label: "Don't Save", variant: "danger" },
          { value: "cancel", label: "Cancel", variant: "ghost" },
        ],
        cancelValue: "cancel",
      });
      if (choice === "cancel") {
        event.preventDefault();
        return;
      }
      if (choice === "save") {
        await saveAll();
        if (Object.values(useDocs.getState().docs).some((d) => d.dirty)) {
          event.preventDefault();
          return;
        }
      } else {
        await Promise.all(dirty.map((d) => ipc.deleteRecovery(d.id).catch(() => {})));
        await saveSessionNow();
        flushSettings();
        flushKeybindings();
        return;
      }
    }
    await flushAllRecovery();
    await saveSessionNow();
    flushSettings();
    flushKeybindings();
  });

  // Window title: "file ● — folder — Saras".
  const updateTitle = () => {
    const { docs, activeId } = useDocs.getState();
    const doc = activeId ? docs[activeId] : undefined;
    const folder = useWorkspace.getState().name;
    const parts = [doc ? `${docTitle(doc)}${doc.dirty ? " ●" : ""}` : null, folder, "Saras"].filter(Boolean);
    void win.setTitle(parts.join(" — "));
  };
  updateTitle();
  useDocs.subscribe(updateTitle);
  useWorkspace.subscribe((s, p) => s.name !== p.name && updateTitle());
}
