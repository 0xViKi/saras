import type { Keybinding } from "./resolver";

const E = "editorFocus";

/**
 * VS Code profile. Application commands work everywhere; editing commands
 * apply to the focused editor (`when: editorFocus`). Basic typing, cursor
 * movement, selection with Shift, Home/End and undo/redo are handled by the
 * editor itself and are not listed here.
 */
export const VSCODE_BINDINGS: readonly Keybinding[] = [
  // Workbench
  { key: "mod+shift+p", command: "workbench.commandPalette" },
  { key: "f1", command: "workbench.commandPalette" },
  { key: "mod+p", command: "workbench.quickOpen" },
  { key: "mod+e", command: "workbench.quickOpen" },
  { key: "mod+,", command: "workbench.openSettings" },
  { key: "mod+k mod+s", command: "workbench.openKeybindings" },
  { key: "mod+b", command: "workbench.toggleSidebar" },
  { key: "mod+shift+e", command: "workbench.showExplorer" },
  { key: "mod+shift+f", command: "workbench.showSearch" },
  { key: "mod+shift+g", command: "workbench.showScm" },
  { key: "mod+shift+h", command: "workbench.replaceInFiles" },
  { key: "mod+k z", command: "workbench.toggleZenMode" },
  { key: "escape", command: "workbench.exitZenMode", when: "zenMode && !editorFocus" },
  { key: "mod+`", command: "workbench.toggleTerminal" },
  { key: "mod+shift+`", command: "workbench.newTerminal" },
  { key: "mod+j", command: "workbench.togglePanel" },
  { key: "mod+shift+c", command: "terminal.copy", when: "terminalFocus" },
  { key: "mod+shift+v", command: "terminal.paste", when: "terminalFocus" },
  { key: "mod+shift+a", command: "terminal.selectAll", when: "terminalFocus" },
  { key: "mod+shift+5", command: "terminal.split", when: "terminalFocus" },
  { key: "mod+pagedown", command: "terminal.focusNext", when: "terminalFocus" },
  { key: "mod+pageup", command: "terminal.focusPrevious", when: "terminalFocus" },
  { key: "mod+shift+k", command: "terminal.clear", when: "terminalFocus" },

  // Files
  { key: "mod+n", command: "file.new" },
  { key: "mod+o", command: "file.open" },
  { key: "mod+k mod+o", command: "file.openFolder" },
  { key: "mod+s", command: "file.save" },
  { key: "mod+shift+s", command: "file.saveAs" },
  { key: "mod+k s", command: "file.saveAll" },

  // Editors and groups
  { key: "mod+w", command: "editor.close" },
  { key: "mod+f4", command: "editor.close" },
  { key: "mod+k mod+w", command: "editor.closeAll" },
  { key: "mod+k w", command: "editor.closeGroup" },
  { key: "mod+k u", command: "editor.closeSaved" },
  { key: "mod+shift+t", command: "editor.reopenClosed" },
  { key: "mod+tab", command: "editor.nextTab" },
  { key: "mod+pagedown", command: "editor.nextTab" },
  { key: "mod+shift+tab", command: "editor.previousTab" },
  { key: "mod+pageup", command: "editor.previousTab" },
  { key: "mod+k shift+enter", command: "editor.togglePin" },
  { key: "mod+\\", command: "editor.splitRight" },
  { key: "mod+k mod+\\", command: "editor.splitDown" },
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ key: `mod+${n}`, command: `editor.focusGroup${n}` })),
  { key: "mod+k mod+arrowright", command: "editor.focusNextGroup" },
  { key: "mod+k mod+arrowleft", command: "editor.focusPreviousGroup" },
  { key: "mod+alt+arrowright", command: "editor.moveToRightGroup" },
  { key: "mod+alt+arrowleft", command: "editor.moveToLeftGroup" },
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({ key: `alt+${n}`, command: `editor.openTab${n}` })),
  { key: "alt+0", command: "editor.openLastTab" },

  // Navigation
  { key: "mod+g", command: "editor.goToLine" },
  { key: "mod+shift+o", command: "editor.goToSymbol" },
  { key: "mod+t", command: "workbench.showWorkspaceSymbols" },
  { key: "f12", command: "editor.goToDefinition", when: E },
  { key: "mod+f12", command: "editor.goToImplementation", when: E },
  { key: "shift+f12", command: "editor.findReferences", when: E },
  { key: "f2", command: "editor.rename", when: E },
  { key: "f8", command: "editor.nextProblem", when: E },
  { key: "shift+f8", command: "editor.previousProblem", when: E },
  { key: "mod+shift+m", command: "workbench.showProblems" },
  { key: "mod+k v", command: "markdown.previewToSide" },
  { key: "mod+alt+i", command: "ai.toggle" },
  { key: "mod+i", command: "ai.addSelection", when: E },
  { key: "mod+shift+v", command: "markdown.preview", when: "editorFocus" },
  { key: "mod+alt+k", command: "editor.toggleBookmark", when: E },
  { key: "alt+f5", command: "git.nextChange", when: E },
  { key: "shift+alt+f5", command: "git.previousChange", when: E },
  { key: "mod+alt+l", command: "editor.nextBookmark", when: E },
  { key: "mod+alt+j", command: "editor.previousBookmark", when: E },
  { key: "mod+shift+\\", command: "editor.jumpToBracket", when: E },
  { key: "alt+arrowleft", command: "editor.cursorSyntaxLeft", when: E },
  { key: "alt+arrowright", command: "editor.cursorSyntaxRight", when: E },

  // Editing
  { key: "alt+arrowup", command: "editor.moveLineUp", when: E },
  { key: "alt+arrowdown", command: "editor.moveLineDown", when: E },
  { key: "shift+alt+arrowup", command: "editor.copyLineUp", when: E },
  { key: "shift+alt+arrowdown", command: "editor.copyLineDown", when: E },
  { key: "mod+shift+k", command: "editor.deleteLine", when: E },
  { key: "mod+enter", command: "editor.insertLineBelow", when: E },
  { key: "mod+shift+enter", command: "editor.insertLineAbove", when: E },
  { key: "mod+/", command: "editor.toggleLineComment", when: E },
  { key: "shift+alt+a", command: "editor.toggleBlockComment", when: E },
  { key: "mod+]", command: "editor.indentLines", when: E },
  { key: "mod+[", command: "editor.outdentLines", when: E },
  { key: "ctrl+space", command: "editor.triggerSuggest", when: E },
  { key: "mod+shift+space", command: "editor.triggerParameterHints", when: E },
  { key: "shift+alt+f", command: "editor.formatDocument", when: E },
  { key: "mod+k mod+f", command: "editor.formatSelection", when: E },

  // Selection and multiple cursors
  { key: "mod+alt+arrowup", command: "editor.addCursorAbove", when: E },
  { key: "mod+alt+arrowdown", command: "editor.addCursorBelow", when: E },
  { key: "mod+shift+arrowup", command: "editor.addCursorAbove", when: E },
  { key: "mod+shift+arrowdown", command: "editor.addCursorBelow", when: E },
  { key: "mod+d", command: "editor.addNextOccurrence", when: E },
  { key: "mod+shift+l", command: "editor.selectAllOccurrences", when: E },
  { key: "mod+l", command: "editor.selectLine", when: E },
  { key: "shift+alt+arrowright", command: "editor.expandSelection", when: E },

  // Folding
  { key: "mod+shift+[", command: "editor.fold", when: E },
  { key: "mod+shift+]", command: "editor.unfold", when: E },
  { key: "mod+k mod+0", command: "editor.foldAll", when: E },
  { key: "mod+k mod+j", command: "editor.unfoldAll", when: E },

  // Find
  { key: "mod+f", command: "editor.find" },
  { key: "mod+h", command: "editor.replace" },
  { key: "f3", command: "editor.findNext", when: `${E} || findWidgetFocus` },
  { key: "shift+f3", command: "editor.findPrevious", when: `${E} || findWidgetFocus` },
  { key: "f4", command: "search.nextResult" },
  { key: "shift+f4", command: "search.previousResult" },
  { key: "mod+alt+enter", command: "search.replaceAll", when: "searchFocus && !inputFocus" },

  // View
  { key: "alt+z", command: "view.toggleWordWrap" },
  { key: "mod+=", command: "view.zoomIn" },
  { key: "mod+-", command: "view.zoomOut" },
  { key: "mod+0", command: "view.zoomReset" },

  // Explorer
  { key: "f2", command: "explorer.rename", when: "explorerFocus" },
  { key: "delete", command: "explorer.delete", when: "explorerFocus" },
];
