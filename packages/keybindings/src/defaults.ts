import type { Keybinding } from "./resolver";

/**
 * Application-level shortcuts for the VS Code profile. Editing keys inside
 * the text area (cursor movement, multi-cursor, comment toggling...) are
 * handled by the editor's own keymap, not here.
 */
export const VSCODE_APP_BINDINGS: readonly Keybinding[] = [
  { key: "mod+shift+p", command: "workbench.commandPalette" },
  { key: "f1", command: "workbench.commandPalette" },
  { key: "mod+p", command: "workbench.quickOpen" },
  { key: "mod+,", command: "workbench.openSettings" },
  { key: "mod+b", command: "workbench.toggleSidebar" },
  { key: "mod+shift+e", command: "workbench.showExplorer" },
  { key: "mod+k z", command: "workbench.toggleZenMode" },
  { key: "mod+n", command: "file.new" },
  { key: "mod+o", command: "file.open" },
  { key: "mod+k mod+o", command: "file.openFolder" },
  { key: "mod+s", command: "file.save" },
  { key: "mod+shift+s", command: "file.saveAs" },
  { key: "mod+k s", command: "file.saveAll" },
  { key: "mod+w", command: "editor.close" },
  { key: "mod+f4", command: "editor.close" },
  { key: "mod+k mod+w", command: "editor.closeAll" },
  { key: "mod+shift+t", command: "editor.reopenClosed" },
  { key: "mod+tab", command: "editor.nextTab" },
  { key: "mod+pagedown", command: "editor.nextTab" },
  { key: "mod+shift+tab", command: "editor.previousTab" },
  { key: "mod+pageup", command: "editor.previousTab" },
  { key: "mod+k shift+enter", command: "editor.togglePin" },
  { key: "mod+g", command: "editor.goToLine" },
  { key: "alt+z", command: "view.toggleWordWrap" },
  { key: "mod+=", command: "view.zoomIn" },
  { key: "mod+-", command: "view.zoomOut" },
  { key: "mod+0", command: "view.zoomReset" },
  { key: "f2", command: "explorer.rename", when: "explorerFocus" },
  { key: "delete", command: "explorer.delete", when: "explorerFocus" },
];
