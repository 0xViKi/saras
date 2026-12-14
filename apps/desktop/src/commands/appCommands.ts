import { adjacentBookmark, EDITOR_COMMANDS, EditorSelection, gotoChange, gotoLine, revertChange, setBookmarksEffect, toggleBookmarkEffect } from "@saras/editor";
import { serializeTheme } from "@saras/themes";
import { ENCODING_LABELS } from "@saras/shared-types";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  activateTabAt,
  allowEditing,
  closeAll,
  closeAllInGroup,
  closeDoc,
  closeGroup,
  closeOthers,
  closeSaved,
  docTitle,
  cycleTab,
  focusAdjacentGroup,
  focusGroupAt,
  moveEditorToSide,
  splitEditor,
  getDoc,
  newUntitled,
  openFile,
  reloadDoc,
  reopenAs,
  reopenClosed,
  saveAll,
  saveDoc,
  setLineEnding,
  togglePin,
  useDocs,
} from "../documents";
import { ipc, isNativeShell } from "../ipc/client";
import { registry } from "../state/docRegistry";
import { parseKeybindings, setUserBindings, useKeybindings } from "../state/keybindings";
import { clampZoom, showSidebar, togglePanel, togglePanelMaximized, toggleSidebar, toggleZen, useLayout } from "../state/layout";
import {
  clearTerminal,
  copyTerminalSelection,
  cycleTerminal,
  killActiveTerminal,
  newTerminal,
  pasteIntoTerminal,
  runInTerminal,
  selectAllInTerminal,
  toggleTerminal,
  useTerminals,
} from "../state/terminal";
import { dirname } from "../lib/paths";
import {
  cancelSearch,
  clearResults,
  collapseAll as collapseSearchResults,
  focusSearch,
  replaceAll,
  runSearch,
  stepResult,
} from "../state/search";
import { ask, openOverlay, promptText, reportError, toast } from "../state/ui";
import {
  commit as gitCommit,
  createBranch,
  openFileChanges,
  refreshNow as refreshGit,
  remoteOp,
  repoPath,
  stage as gitStage,
  unstage as gitUnstage,
  useGit,
} from "../state/git";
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
import { lspCommands } from "../lsp/commands";
import { formatCommands } from "../format/commands";
import { toolCommands } from "../tools/commands";
import { aiCommands } from "../ai/commands";
import { diagramCommands } from "../diagrams/commands";

const active = () => useDocs.getState().activeId;
const gitReady = () => useGit.getState().phase === "ready";
/** Repository-relative path of the active file, if it is in the repository. */
const activeRepoPath = () => {
  const p = getDoc(active() ?? "")?.path;
  return p ? repoPath(p) : null;
};
const hasActive = () => active() !== null;
const hasFolder = () => useWorkspace.getState().root !== null;
const activeView = () => (hasActive() ? registry.activeView() : null);
const hasTerminal = () => useTerminals.getState().tabs.length > 0;
const multipleGroups = () => Object.keys(useDocs.getState().groups).length > 1;

/** A planned feature that is not built yet says so instead of doing
 *  nothing. */
function notAvailable(feature: string, phase: string) {
  return () => toast("info", `${feature} is not available yet`, `It is planned for ${phase}.`);
}

async function inspectActiveFile(): Promise<void> {
  const doc = getDoc(active() ?? "");
  if (!doc?.path) return;
  try {
    const r = await ipc.inspectFile(doc.path);
    const endings = [r.lf && `${r.lf.toLocaleString()} LF`, r.crlf && `${r.crlf.toLocaleString()} CRLF`, r.cr && `${r.cr.toLocaleString()} CR`].filter(Boolean).join(", ") || "none";
    await ask({
      title: `Encoding of ${docTitle(doc)}`,
      message: `Detected ${ENCODING_LABELS[r.encoding]}${r.bom ? ` with a ${r.bom} byte order mark` : ""}. ${r.validUtf8 ? "Every byte is valid UTF-8." : `Not valid UTF-8 (first invalid byte at offset ${r.firstInvalidUtf8?.toLocaleString()}).`}`,
      detail: [
        `Size: ${r.size.toLocaleString()} bytes`,
        `Line endings: ${endings}`,
        `Plain ASCII: ${r.nonAscii ? "no" : "yes"}`,
        `NUL bytes: ${r.nulBytes.toLocaleString()}${r.binary ? " (looks binary)" : ""}`,
        doc.status === "ready" ? `Open in the editor as ${ENCODING_LABELS[doc.encoding]}${doc.hasBom ? " with BOM" : ""}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
      buttons: [{ value: "ok", label: "Close", variant: "primary" }],
      cancelValue: "ok",
    });
  } catch (err) {
    reportError("Could not inspect the file", err);
  }
}

/** Commands that run a CodeMirror command on the focused editor. */
function editorCommands(skip: ReadonlySet<string>): Command[] {
  return Object.entries(EDITOR_COMMANDS)
    .filter(([id]) => !skip.has(id))
    .map(([id, def]) => ({
      id,
      title: def.title,
      category: def.category,
      enabled: () => !!activeView(),
      run: () => {
        const v = activeView();
        if (!v) return;
        def.run(v);
        // Commands that open a panel (find) put focus in it; leave it there.
        if (!v.dom.contains(document.activeElement)) v.focus();
      },
    }));
}

function navigationCommands(): Command[] {
  const goBookmark = (dir: 1 | -1) => () => {
    const v = activeView();
    if (!v) return;
    const pos = adjacentBookmark(v.state, dir);
    if (pos === null) return toast("info", "No bookmarks in this file");
    v.dispatch({ selection: EditorSelection.cursor(pos), scrollIntoView: true });
  };
  return [
    { id: "editor.goToSymbol", title: "Go to Symbol in Editor…", category: "Go", enabled: () => !!activeView(), run: () => openOverlay("symbols") },
    {
      id: "editor.toggleBookmark",
      title: "Toggle Bookmark",
      category: "Go",
      enabled: () => !!activeView(),
      run: () => {
        const v = activeView();
        const id = active();
        if (!v || !id) return;
        // Every group showing the document gets the same bookmark.
        registry.broadcast(id, [toggleBookmarkEffect.of(v.state.selection.main.head)]);
      },
    },
    { id: "editor.nextBookmark", title: "Next Bookmark", category: "Go", enabled: () => !!activeView(), run: goBookmark(1) },
    { id: "editor.previousBookmark", title: "Previous Bookmark", category: "Go", enabled: () => !!activeView(), run: goBookmark(-1) },
    { id: "editor.listBookmarks", title: "Go to Bookmark…", category: "Go", enabled: () => !!activeView(), run: () => openOverlay("bookmarks") },
    {
      id: "editor.clearBookmarks",
      title: "Clear Bookmarks in File",
      category: "Go",
      enabled: () => !!activeView(),
      run: () => {
        const id = active();
        if (id) registry.broadcast(id, [setBookmarksEffect.of([])]);
      },
    },
  ];
}

function groupCommands(): Command[] {
  const focus = [1, 2, 3, 4, 5, 6, 7, 8].map<Command>((n) => ({
    id: `editor.focusGroup${n}`,
    title: `Focus Editor Group ${n}`,
    category: "View",
    palette: n <= 3,
    run: () => {
      const ids = Object.keys(useDocs.getState().groups);
      // Ctrl+N on the first missing group splits to the right (as VS Code).
      if (n === ids.length + 1 && hasActive()) splitEditor("right");
      else focusGroupAt(n - 1);
    },
  }));
  const tabs = [1, 2, 3, 4, 5, 6, 7, 8, 9].map<Command>((n) => ({
    id: `editor.openTab${n}`,
    title: `Open Editor at Position ${n}`,
    category: "View",
    palette: false,
    run: () => activateTabAt(n - 1),
  }));
  return [
    ...focus,
    ...tabs,
    { id: "editor.openLastTab", title: "Open Last Editor in Group", category: "View", palette: false, run: () => activateTabAt(-1) },
    { id: "editor.splitRight", title: "Split Editor Right", category: "View", run: () => void splitEditor("right") },
    { id: "editor.splitDown", title: "Split Editor Down", category: "View", run: () => void splitEditor("down") },
    { id: "editor.splitLeft", title: "Split Editor Left", category: "View", run: () => void splitEditor("left") },
    { id: "editor.splitUp", title: "Split Editor Up", category: "View", run: () => void splitEditor("up") },
    { id: "editor.focusNextGroup", title: "Focus Next Editor Group", category: "View", enabled: multipleGroups, run: () => focusAdjacentGroup(1) },
    { id: "editor.focusPreviousGroup", title: "Focus Previous Editor Group", category: "View", enabled: multipleGroups, run: () => focusAdjacentGroup(-1) },
    { id: "editor.moveToRightGroup", title: "Move Editor into Right Group", category: "View", enabled: hasActive, run: () => moveEditorToSide("right", false) },
    { id: "editor.moveToLeftGroup", title: "Move Editor into Left Group", category: "View", enabled: hasActive, run: () => moveEditorToSide("left", false) },
    { id: "editor.moveToBelowGroup", title: "Move Editor into Group Below", category: "View", enabled: hasActive, run: () => moveEditorToSide("down", false) },
    { id: "editor.copyToRightGroup", title: "Open Editor in Right Group", category: "View", enabled: hasActive, run: () => moveEditorToSide("right", true) },
    { id: "editor.closeGroup", title: "Close Editor Group", category: "View", run: () => void closeGroup(useDocs.getState().activeGroupId) },
    {
      id: "editor.closeOtherGroups",
      title: "Close Other Editor Groups",
      category: "View",
      enabled: multipleGroups,
      run: async () => {
        const keep = useDocs.getState().activeGroupId;
        for (const g of Object.keys(useDocs.getState().groups)) {
          if (g !== keep && !(await closeGroup(g))) return;
        }
      },
    },
    { id: "editor.closeAllInGroup", title: "Close All Editors in Group", category: "View", run: () => void closeAllInGroup() },
    {
      id: "workbench.toggleTabLayout",
      title: "Toggle Vertical Tabs",
      category: "View",
      run: () => void setSetting("workbench.tabLayout", getSetting("workbench.tabLayout") === "vertical" ? "horizontal" : "vertical"),
    },
  ];
}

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

async function importKeybindingsFile() {
  const [path] = await ipc.openFileDialog();
  if (!path) return;
  const file = await ipc.readTextFile(path);
  let raw: unknown;
  try {
    raw = JSON.parse(file.content);
  } catch {
    toast("danger", "Not a valid keybindings file", "The file is not valid JSON.");
    return;
  }
  const { bindings, rejected } = parseKeybindings(raw);
  if (!bindings.length) {
    toast("danger", "No keybindings imported", rejected.join("\n") || "The file has no entries.");
    return;
  }
  const choice = await ask({
    title: "Import keyboard shortcuts",
    message: `Replace your ${useKeybindings.getState().user.length} keybinding changes with the ${bindings.length} in this file?`,
    detail: rejected.length ? `${rejected.length} invalid entries will be skipped.` : undefined,
    buttons: [
      { value: "cancel", label: "Cancel", variant: "ghost" },
      { value: "import", label: "Import", variant: "primary" },
    ],
    cancelValue: "cancel",
  });
  if (choice !== "import") return;
  setUserBindings(bindings);
  toast(rejected.length ? "warning" : "success", `Imported ${bindings.length} keybindings`, rejected.length ? rejected.join("\n") : undefined);
}

export function registerAppCommands(): () => void {
  const commands: Command[] = [
    // Workbench
    { id: "workbench.commandPalette", title: "Show All Commands", category: "View", palette: false, run: () => openOverlay("palette") },
    { id: "workbench.quickOpen", title: "Go to File…", category: "File", run: () => openOverlay("quickOpen"), enabled: hasFolder },
    { id: "workbench.openSettings", title: "Open Settings", category: "Preferences", run: () => openOverlay("settings") },
    { id: "workbench.toggleSidebar", title: "Toggle Sidebar", category: "View", run: toggleSidebar },
    { id: "workbench.showExplorer", title: "Show Explorer", category: "View", run: () => showSidebar("explorer") },
    {
      id: "workbench.showSearch",
      title: "Search: Find in Files",
      category: "Search",
      run: () => {
        showSidebar("search");
        focusSearch();
      },
    },
    {
      id: "workbench.replaceInFiles",
      title: "Search: Replace in Files",
      category: "Search",
      run: () => {
        showSidebar("search");
        focusSearch({ replace: true });
      },
    },
    { id: "search.nextResult", title: "Search: Go to Next Result", category: "Search", run: () => stepResult(1) },
    { id: "search.previousResult", title: "Search: Go to Previous Result", category: "Search", run: () => stepResult(-1) },
    { id: "search.refresh", title: "Search: Refresh", category: "Search", run: () => runSearch() },
    { id: "search.cancel", title: "Search: Cancel", category: "Search", run: cancelSearch },
    { id: "search.clear", title: "Search: Clear Results", category: "Search", run: clearResults },
    { id: "search.collapseAll", title: "Search: Collapse All", category: "Search", run: collapseSearchResults },
    { id: "search.replaceAll", title: "Search: Replace All in Files", category: "Search", run: replaceAll },
    { id: "workbench.showOutline", title: "Show Outline", category: "View", run: () => showSidebar("outline") },
    { id: "workbench.toggleZenMode", title: "Toggle Zen Mode", category: "View", run: toggleZen },
    { id: "workbench.exitZenMode", title: "Exit Zen Mode", category: "View", palette: false, run: () => useLayout.setState({ zen: false }), enabled: () => useLayout.getState().zen },
    { id: "workbench.toggleTerminal", title: "Toggle Terminal", category: "View", run: () => void toggleTerminal() },
    { id: "workbench.togglePanel", title: "Toggle Panel", category: "View", run: togglePanel },
    { id: "workbench.toggleMaximizedPanel", title: "Toggle Maximized Panel", category: "View", run: togglePanelMaximized },
    { id: "workbench.newTerminal", title: "Terminal: New Terminal", category: "Terminal", run: () => void newTerminal() },
    {
      id: "terminal.newWithShell",
      title: "Terminal: New Terminal with Shell…",
      category: "Terminal",
      run: () => openOverlay("shells"),
    },
    {
      id: "terminal.newInFileFolder",
      title: "Terminal: New Terminal in Folder of Active File",
      category: "Terminal",
      enabled: () => !!(active() && getDoc(active()!)?.path),
      run: () => void newTerminal({ cwd: dirname(getDoc(active()!)!.path!) }),
    },
    { id: "terminal.split", title: "Terminal: Split Terminal", category: "Terminal", run: () => void newTerminal({ split: true }) },
    { id: "terminal.kill", title: "Terminal: Kill the Active Terminal", category: "Terminal", run: killActiveTerminal, enabled: hasTerminal },
    { id: "terminal.clear", title: "Terminal: Clear", category: "Terminal", run: clearTerminal, enabled: hasTerminal },
    { id: "terminal.copy", title: "Terminal: Copy Selection", category: "Terminal", run: () => void copyTerminalSelection(), enabled: hasTerminal },
    { id: "terminal.paste", title: "Terminal: Paste", category: "Terminal", run: () => void pasteIntoTerminal(), enabled: hasTerminal },
    { id: "terminal.selectAll", title: "Terminal: Select All", category: "Terminal", run: selectAllInTerminal, enabled: hasTerminal },
    { id: "terminal.focusNext", title: "Terminal: Focus Next Terminal", category: "Terminal", run: () => cycleTerminal(1), enabled: hasTerminal },
    { id: "terminal.focusPrevious", title: "Terminal: Focus Previous Terminal", category: "Terminal", run: () => cycleTerminal(-1), enabled: hasTerminal },
    {
      id: "terminal.runSelectedText",
      title: "Terminal: Run Selected Text in Active Terminal",
      category: "Terminal",
      enabled: () => !!activeView(),
      run: () => {
        const v = activeView();
        if (!v) return;
        const sel = v.state.selection.main;
        const text = sel.empty ? v.state.doc.lineAt(sel.head).text : v.state.sliceDoc(sel.from, sel.to);
        if (text.trim()) void runInTerminal(text);
      },
    },
    {
      id: "file.reopenInHex",
      title: "Reopen in Hex Viewer",
      category: "File",
      enabled: () => !!(active() && getDoc(active()!)?.path && getDoc(active()!)?.viewer !== "hex"),
      run: () => void reopenAs(active()!, "hex"),
    },
    {
      id: "file.reopenAsText",
      title: "Reopen in Text Editor",
      category: "File",
      enabled: () => getDoc(active() ?? "")?.viewer === "hex",
      run: () => void reopenAs(active()!, null),
    },
    {
      id: "file.inspectEncoding",
      title: "Inspect File Encoding and Line Endings",
      category: "File",
      enabled: () => !!(active() && getDoc(active()!)?.path),
      run: () => void inspectActiveFile(),
    },
    { id: "workbench.focusEditor", title: "Focus Active Editor", category: "View", run: () => activeView()?.focus(), enabled: () => !!activeView() },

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
    { id: "editor.closeSaved", title: "Close Saved Editors in Group", category: "View", run: () => void closeSaved() },
    { id: "editor.reopenClosed", title: "Reopen Closed Editor", category: "View", run: reopenClosed },
    { id: "editor.nextTab", title: "Next Editor", category: "View", run: () => cycleTab(1) },
    { id: "editor.previousTab", title: "Previous Editor", category: "View", run: () => cycleTab(-1) },
    { id: "editor.togglePin", title: "Pin / Unpin Editor", category: "View", run: () => togglePin(active()!), enabled: hasActive },
    { id: "editor.allowEdit", title: "Allow Editing This File", category: "File", palette: false, run: () => allowEditing(active()!), enabled: hasActive },

    // Editing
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
    { id: "workbench.openKeybindings", title: "Open Keyboard Shortcuts", category: "Preferences", run: () => openOverlay("keybindings") },
    {
      id: "keybindings.export",
      title: "Export Keyboard Shortcuts…",
      category: "Preferences",
      run: () => exportText("saras-keybindings.json", JSON.stringify(useKeybindings.getState().user, null, 2) + "\n"),
    },
    { id: "keybindings.import", title: "Import Keyboard Shortcuts…", category: "Preferences", run: importKeybindingsFile },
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
    ...groupCommands(),
    ...navigationCommands(),
    ...gitCommands(),
    ...lspCommands(),
    ...formatCommands(),
    ...toolCommands(),
    ...aiCommands(),
    ...diagramCommands(),
  ];
  const defined = new Set(commands.map((c) => c.id));
  return registerCommands([...commands, ...editorCommands(defined)]);
}

function gitCommands(): Command[] {
  const editorView = () => activeView();
  return [
    { id: "workbench.showScm", title: "Show Source Control", category: "View", run: () => showSidebar("scm") },
    { id: "git.refresh", title: "Git: Refresh", category: "Git", enabled: gitReady, run: () => void refreshGit() },
    {
      id: "git.commit",
      title: "Git: Commit",
      category: "Git",
      enabled: gitReady,
      run: () => {
        if (!useGit.getState().message.trim() && !useGit.getState().amend) {
          showSidebar("scm");
          requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".scm__message")?.focus());
          return;
        }
        void gitCommit();
      },
    },
    { id: "git.stageAll", title: "Git: Stage All Changes", category: "Git", enabled: gitReady, run: () => void gitStage([]) },
    { id: "git.unstageAll", title: "Git: Unstage All Changes", category: "Git", enabled: gitReady, run: () => void gitUnstage([]) },
    { id: "git.stageFile", title: "Git: Stage Active File", category: "Git", enabled: () => gitReady() && !!activeRepoPath(), run: () => void gitStage([activeRepoPath()!]) },
    { id: "git.unstageFile", title: "Git: Unstage Active File", category: "Git", enabled: () => gitReady() && !!activeRepoPath(), run: () => void gitUnstage([activeRepoPath()!]) },
    {
      id: "git.openChanges",
      title: "Git: Open Changes of Active File",
      category: "Git",
      enabled: () => gitReady() && !!activeRepoPath(),
      run: () => {
        if (!openFileChanges(getDoc(active()!)!.path!)) toast("info", "The file has no changes");
      },
    },
    { id: "git.fetch", title: "Git: Fetch", category: "Git", enabled: gitReady, run: () => void remoteOp("fetch") },
    { id: "git.pull", title: "Git: Pull", category: "Git", enabled: gitReady, run: () => void remoteOp("pull") },
    { id: "git.push", title: "Git: Push", category: "Git", enabled: gitReady, run: () => void remoteOp("push") },
    { id: "git.checkout", title: "Git: Switch Branch…", category: "Git", enabled: gitReady, run: () => openOverlay("branches") },
    {
      id: "git.createBranch",
      title: "Git: Create Branch…",
      category: "Git",
      enabled: gitReady,
      run: async () => {
        const name = await promptText({
          title: "Create branch",
          message: "The new branch starts at the current commit and is checked out.",
          placeholder: "Branch name",
          okLabel: "Create",
          validate: branchNameProblem,
        });
        if (name) await createBranch(name.trim());
      },
    },
    { id: "git.nextChange", title: "Go to Next Change", category: "Git", enabled: () => !!editorView(), run: () => void (editorView() && gotoChange(editorView()!, 1)) },
    { id: "git.previousChange", title: "Go to Previous Change", category: "Git", enabled: () => !!editorView(), run: () => void (editorView() && gotoChange(editorView()!, -1)) },
    {
      id: "git.revertChange",
      title: "Git: Revert Change at Cursor",
      category: "Git",
      enabled: () => !!editorView(),
      run: () => {
        if (editorView() && !revertChange(editorView()!)) toast("info", "There is no change at the cursor");
      },
    },
  ];
}

/** Why a branch name would be refused, roughly as git check-ref-format does. */
export function branchNameProblem(raw: string): string | null {
  const n = raw.trim();
  if (!n) return "Enter a name";
  if (n.startsWith("-")) return "A branch name cannot start with -";
  if (/[\s~^:?*\[\\\x00-\x1f\x7f]/.test(n)) return "Spaces and ~ ^ : ? * [ \\ are not allowed";
  if (n.includes("..") || n.includes("@{") || n.includes("//")) return "\"..\", \"@{\" and \"//\" are not allowed";
  if (n.endsWith(".") || n.endsWith("/") || n.endsWith(".lock") || n.startsWith("/") || n === "@") return "That name is not allowed";
  if (n.split("/").some((part) => part.startsWith("."))) return "Parts of the name cannot start with a dot";
  return null;
}
