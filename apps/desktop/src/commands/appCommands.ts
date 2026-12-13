import { gotoLine, openSearchPanel } from "@saras/editor";
import { serializeTheme } from "@saras/themes";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  allowEditing,
  closeAll,
  closeDoc,
  closeOthers,
  closeSaved,
  cycleTab,
  getDoc,
  newUntitled,
  openFile,
  reloadDoc,
  reopenClosed,
  saveAll,
  saveDoc,
  setLineEnding,
  togglePin,
  useDocs,
} from "../documents";
import { ipc, isNativeShell } from "../ipc/client";
import { registry } from "../state/docRegistry";
import { clampZoom, showSidebar, toggleSidebar, toggleZen, useLayout } from "../state/layout";
import { ask, openOverlay, reportError, toast } from "../state/ui";
import {
  closeFolder,
  collapseAll,
  deleteEntry,
  openFolderDialog,
  refreshAll,
  setEditing,
  targetDirectory,
  useWorkspace,
} from "../state/workspace";
import { exportSettings, getSetting, importSettings, setSetting } from "../settings/store";
import { activeTheme } from "../theme";
import { registerCommands, type Command } from "./registry";

const active = () => useDocs.getState().activeId;
const hasActive = () => active() !== null;
const hasFolder = () => useWorkspace.getState().root !== null;
const activeView = () => (hasActive() ? registry.activeView() : null);

async function setZoom(z: number) {
  const zoom = clampZoom(z);
  useLayout.setState({ zoom });
  if (isNativeShell()) await getCurrentWebview().setZoom(zoom);
}

async function openFiles() {
  try {
    for (const path of await ipc.openFileDialog()) await openFile(path);
  } catch (err) {
    reportError("Could not open file", err);
  }
}

/** Write text to a user-chosen file (exports). */
async function exportText(name: string, text: string) {
  const path = await ipc.saveAsDialog(name);
  if (!path) return;
  await ipc.writeTextFile(path, { content: text, encoding: "utf8", hasBom: false, lineEnding: "lf", overwrite: true });
  toast("success", `Exported ${name}`);
}

async function importSettingsFile() {
  const [path] = await ipc.openFileDialog();
  if (!path) return;
  const file = await ipc.readTextFile(path);
  let parsed: unknown;
  try {
    parsed = JSON.parse(file.content);
  } catch {
    toast("danger", "Not a valid settings file", "The file is not valid JSON.");
    return;
  }
  const choice = await ask({
    title: "Import settings",
    message: "Replace all current settings with the imported ones?",
    buttons: [
      { value: "import", label: "Import", variant: "primary" },
      { value: "cancel", label: "Cancel", variant: "ghost" },
    ],
    cancelValue: "cancel",
  });
  if (choice !== "import") return;
  const rejected = importSettings(parsed);
  toast(rejected.length ? "warning" : "success", "Settings imported", rejected.length ? `Ignored invalid values: ${rejected.join(", ")}` : undefined);
}

export function registerAppCommands(): () => void {
  const commands: Command[] = [
    // Workbench
    { id: "workbench.commandPalette", title: "Show All Commands", category: "View", palette: false, run: () => openOverlay("palette") },
    { id: "workbench.quickOpen", title: "Go to File…", category: "File", run: () => openOverlay("quickOpen"), enabled: hasFolder },
    { id: "workbench.openSettings", title: "Open Settings", category: "Preferences", run: () => openOverlay("settings") },
    { id: "workbench.toggleSidebar", title: "Toggle Sidebar", category: "View", run: toggleSidebar },
    { id: "workbench.showExplorer", title: "Show Explorer", category: "View", run: () => showSidebar("explorer") },
    { id: "workbench.toggleZenMode", title: "Toggle Zen Mode", category: "View", run: toggleZen },

    // Files
    { id: "file.new", title: "New Untitled File", category: "File", run: () => void newUntitled() },
    { id: "file.open", title: "Open File…", category: "File", run: openFiles },
    { id: "file.openFolder", title: "Open Folder…", category: "File", run: openFolderDialog },
    { id: "file.openRecentFolder", title: "Open Recent Folder…", category: "File", run: () => openOverlay("recentFolders") },
    { id: "file.closeFolder", title: "Close Folder", category: "File", run: closeFolder, enabled: hasFolder },
    { id: "file.save", title: "Save", category: "File", run: () => void saveDoc(active()!), enabled: hasActive },
    { id: "file.saveAs", title: "Save As…", category: "File", run: () => void saveDoc(active()!, { saveAs: true }), enabled: hasActive },
    { id: "file.saveAll", title: "Save All", category: "File", run: saveAll },
    {
      id: "file.revert",
      title: "Revert File (Reload from Disk)",
      category: "File",
      enabled: () => !!getDoc(active() ?? "")?.path,
      run: async () => {
        const id = active()!;
        const doc = getDoc(id);
        if (doc?.dirty) {
          const choice = await ask({
            title: "Revert file",
            message: "Discard your unsaved changes and reload the file from disk?",
            buttons: [
              { value: "revert", label: "Revert", variant: "danger" },
              { value: "cancel", label: "Cancel", variant: "ghost" },
            ],
            cancelValue: "cancel",
          });
          if (choice !== "revert") return;
        }
        await reloadDoc(id);
      },
    },

    // Editor tabs
    { id: "editor.close", title: "Close Editor", category: "View", run: () => void closeDoc(active()!), enabled: hasActive },
    { id: "editor.closeAll", title: "Close All Editors", category: "View", run: () => void closeAll() },
    { id: "editor.closeOthers", title: "Close Other Editors", category: "View", run: () => void closeOthers(active()!), enabled: hasActive },
    { id: "editor.closeSaved", title: "Close Saved Editors", category: "View", run: () => void closeSaved() },
    { id: "editor.reopenClosed", title: "Reopen Closed Editor", category: "View", run: reopenClosed },
    { id: "editor.nextTab", title: "Next Editor", category: "View", run: () => cycleTab(1) },
    { id: "editor.previousTab", title: "Previous Editor", category: "View", run: () => cycleTab(-1) },
    { id: "editor.togglePin", title: "Pin / Unpin Editor", category: "View", run: () => togglePin(active()!), enabled: hasActive },
    { id: "editor.allowEdit", title: "Allow Editing This File", category: "File", palette: false, run: () => allowEditing(active()!), enabled: hasActive },

    // Editing
    {
      id: "editor.find",
      title: "Find / Replace in File",
      category: "Edit",
      enabled: () => !!activeView(),
      run: () => {
        const v = activeView();
        if (v) openSearchPanel(v);
      },
    },
    {
      id: "editor.goToLine",
      title: "Go to Line…",
      category: "Go",
      enabled: () => !!activeView(),
      run: () => {
        const v = activeView();
        if (v) gotoLine(v);
      },
    },
    { id: "editor.changeLanguage", title: "Change Language Mode…", category: "Editor", run: () => openOverlay("language"), enabled: hasActive },
    { id: "editor.changeEncoding", title: "Change File Encoding…", category: "Editor", run: () => openOverlay("encoding"), enabled: hasActive },
    { id: "editor.lineEndingLf", title: "Change Line Endings to LF", category: "Editor", run: () => setLineEnding(active()!, "lf"), enabled: hasActive },
    { id: "editor.lineEndingCrlf", title: "Change Line Endings to CRLF", category: "Editor", run: () => setLineEnding(active()!, "crlf"), enabled: hasActive },

    // View
    { id: "view.toggleWordWrap", title: "Toggle Word Wrap", category: "View", run: () => void setSetting("editor.wordWrap", !getSetting("editor.wordWrap")) },
    {
      id: "view.toggleColorScheme",
      title: "Toggle Light / Dark Theme",
      category: "Preferences",
      run: () => void setSetting("appearance.colorScheme", activeTheme().kind === "dark" ? "light" : "dark"),
    },
    { id: "view.zoomIn", title: "Zoom In", category: "View", run: () => setZoom(useLayout.getState().zoom + 0.1) },
    { id: "view.zoomOut", title: "Zoom Out", category: "View", run: () => setZoom(useLayout.getState().zoom - 0.1) },
    { id: "view.zoomReset", title: "Reset Zoom", category: "View", run: () => setZoom(1) },

    // Explorer
    {
      id: "explorer.newFile",
      title: "New File in Explorer",
      category: "Explorer",
      enabled: hasFolder,
      run: () => {
        showSidebar("explorer");
        setEditing({ kind: "newFile", parent: targetDirectory()! });
      },
    },
    {
      id: "explorer.newFolder",
      title: "New Folder in Explorer",
      category: "Explorer",
      enabled: hasFolder,
      run: () => {
        showSidebar("explorer");
        setEditing({ kind: "newFolder", parent: targetDirectory()! });
      },
    },
    {
      id: "explorer.rename",
      title: "Rename Selected",
      category: "Explorer",
      palette: false,
      run: () => {
        const sel = useWorkspace.getState().selected;
        if (sel) setEditing({ kind: "rename", path: sel });
      },
    },
    {
      id: "explorer.delete",
      title: "Delete Selected",
      category: "Explorer",
      palette: false,
      run: () => {
        const sel = useWorkspace.getState().selected;
        if (sel) void deleteEntry(sel);
      },
    },
    { id: "explorer.refresh", title: "Refresh Explorer", category: "Explorer", run: refreshAll, enabled: hasFolder },
    { id: "explorer.collapseAll", title: "Collapse Folders in Explorer", category: "Explorer", run: collapseAll, enabled: hasFolder },
    {
      id: "explorer.toggleHidden",
      title: "Toggle Hidden Files",
      category: "Explorer",
      run: () => void setSetting("explorer.showHidden", !getSetting("explorer.showHidden")),
    },

    // Preferences
    { id: "settings.export", title: "Export Settings…", category: "Preferences", run: () => exportText("saras-settings.json", exportSettings()) },
    { id: "settings.import", title: "Import Settings…", category: "Preferences", run: importSettingsFile },
    {
      id: "theme.export",
      title: "Export Current Theme…",
      category: "Preferences",
      run: () => {
        const t = activeTheme();
        return exportText(`${t.id}.theme.json`, serializeTheme(t));
      },
    },
  ];
  return registerCommands(commands);
}
