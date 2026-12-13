import { startCompletion } from "@codemirror/autocomplete";
import {
  addCursorAbove,
  addCursorBelow,
  copyLineDown,
  copyLineUp,
  cursorMatchingBracket,
  cursorSyntaxLeft,
  cursorSyntaxRight,
  deleteLine,
  indentLess,
  indentMore,
  indentSelection,
  insertBlankLine,
  moveLineDown,
  moveLineUp,
  redo,
  selectAll,
  selectLine,
  selectParentSyntax,
  toggleBlockComment,
  toggleComment,
  transposeChars,
  undo,
} from "@codemirror/commands";
import { foldAll, foldCode, unfoldAll, unfoldCode } from "@codemirror/language";
import { EMACS_COMMANDS } from "./emacs";
import { gotoLine, selectNextOccurrence, selectSelectionMatches } from "@codemirror/search";
import {
  findNextMatch,
  findPreviousMatch,
  openFind,
  openReplace,
  selectAllMatches,
  toggleFindInSelection,
} from "./find";
import { EditorSelection } from "@codemirror/state";
import type { Command, EditorView } from "@codemirror/view";

/** Insert a blank line above the cursor's line and move there. */
const insertBlankLineAbove: Command = (view) => {
  if (view.state.readOnly) return false;
  const changes = view.state.changeByRange((range) => {
    const line = view.state.doc.lineAt(range.head);
    const indent = /^\s*/.exec(line.text)![0];
    return {
      changes: { from: line.from, insert: indent + view.state.lineBreak },
      range: EditorSelection.cursor(line.from + indent.length),
    };
  });
  view.dispatch(view.state.update(changes, { scrollIntoView: true, userEvent: "input" }));
  return true;
};

export interface EditorCommandDef {
  title: string;
  category: "Edit" | "Selection" | "Go" | "View" | "Find";
  run: Command;
}

/**
 * Named editing actions. The application binds keys to these (so they are
 * listed, searchable and rebindable in one place); the editor's own keymap
 * only keeps basic typing, cursor movement and undo/redo.
 */
export const EDITOR_COMMANDS: Record<string, EditorCommandDef> = {
  "editor.selectAll": { title: "Select All", category: "Selection", run: selectAll },
  "editor.undo": { title: "Undo", category: "Edit", run: undo },
  "editor.redo": { title: "Redo", category: "Edit", run: redo },
  "editor.copyLineDown": { title: "Copy Line Down", category: "Edit", run: copyLineDown },
  "editor.copyLineUp": { title: "Copy Line Up", category: "Edit", run: copyLineUp },
  "editor.moveLineDown": { title: "Move Line Down", category: "Edit", run: moveLineDown },
  "editor.moveLineUp": { title: "Move Line Up", category: "Edit", run: moveLineUp },
  "editor.deleteLine": { title: "Delete Line", category: "Edit", run: deleteLine },
  "editor.insertLineBelow": { title: "Insert Line Below", category: "Edit", run: insertBlankLine },
  "editor.insertLineAbove": { title: "Insert Line Above", category: "Edit", run: insertBlankLineAbove },
  "editor.toggleLineComment": { title: "Toggle Line Comment", category: "Edit", run: toggleComment },
  "editor.toggleBlockComment": { title: "Toggle Block Comment", category: "Edit", run: toggleBlockComment },
  "editor.indentLines": { title: "Indent Line", category: "Edit", run: indentMore },
  "editor.outdentLines": { title: "Outdent Line", category: "Edit", run: indentLess },
  "editor.reindentLines": { title: "Reindent Lines", category: "Edit", run: indentSelection },
  "editor.transposeChars": { title: "Transpose Characters", category: "Edit", run: transposeChars },
  "editor.triggerSuggest": { title: "Trigger Suggestions", category: "Edit", run: startCompletion },
  "editor.addCursorAbove": { title: "Add Cursor Above", category: "Selection", run: addCursorAbove },
  "editor.addCursorBelow": { title: "Add Cursor Below", category: "Selection", run: addCursorBelow },
  "editor.addNextOccurrence": { title: "Add Selection to Next Find Match", category: "Selection", run: selectNextOccurrence },
  "editor.selectAllOccurrences": { title: "Select All Occurrences", category: "Selection", run: selectSelectionMatches },
  "editor.selectLine": { title: "Expand Line Selection", category: "Selection", run: selectLine },
  "editor.expandSelection": { title: "Expand Selection", category: "Selection", run: selectParentSyntax },
  "editor.cursorSyntaxLeft": { title: "Move Cursor by Syntax Left", category: "Go", run: cursorSyntaxLeft },
  "editor.cursorSyntaxRight": { title: "Move Cursor by Syntax Right", category: "Go", run: cursorSyntaxRight },
  "editor.jumpToBracket": { title: "Go to Bracket", category: "Go", run: cursorMatchingBracket },
  "editor.goToLine": { title: "Go to Line…", category: "Go", run: gotoLine },
  "editor.fold": { title: "Fold", category: "View", run: foldCode },
  "editor.unfold": { title: "Unfold", category: "View", run: unfoldCode },
  "editor.foldAll": { title: "Fold All", category: "View", run: foldAll },
  "editor.unfoldAll": { title: "Unfold All", category: "View", run: unfoldAll },
  "editor.find": { title: "Find", category: "Find", run: openFind },
  "editor.replace": { title: "Replace", category: "Find", run: openReplace },
  "editor.findNext": { title: "Find Next", category: "Find", run: findNextMatch },
  "editor.findPrevious": { title: "Find Previous", category: "Find", run: findPreviousMatch },
  "editor.selectAllMatches": { title: "Select All Matches of Find", category: "Find", run: selectAllMatches },
  "editor.toggleFindInSelection": { title: "Toggle Find in Selection", category: "Find", run: toggleFindInSelection },
  ...EMACS_COMMANDS,
};

export function runEditorCommand(id: string, view: EditorView): boolean {
  const cmd = EDITOR_COMMANDS[id];
  return cmd ? cmd.run(view) : false;
}
