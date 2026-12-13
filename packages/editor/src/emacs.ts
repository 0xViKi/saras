/**
 * Emacs-style editing: the mark and region, a kill ring with appending
 * kills and yank-pop, and the common movement and editing commands. These
 * are named commands; the application binds them (including `C-x` chords)
 * in its Emacs keyboard profile, so every chord is resolved in one place.
 *
 * This is an Emacs-like profile, not an Emacs implementation: there is no
 * Lisp, no minibuffer, no keyboard macros and no rectangle commands.
 */
import {
  cursorCharLeft,
  cursorCharRight,
  cursorDocEnd,
  cursorDocStart,
  cursorGroupBackward,
  cursorGroupForward,
  cursorLineDown,
  cursorLineEnd,
  cursorLineStart,
  cursorLineUp,
  cursorPageDown,
  cursorPageUp,
  deleteCharForward,
  insertNewlineAndIndent,
  selectAll,
  selectCharLeft,
  selectCharRight,
  selectDocEnd,
  selectDocStart,
  selectGroupBackward,
  selectGroupForward,
  selectLineDown,
  selectLineEnd,
  selectLineStart,
  selectLineUp,
  selectPageDown,
  selectPageUp,
  splitLine,
  transposeChars,
} from "@codemirror/commands";
import { EditorSelection, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { EditorView, type Command } from "@codemirror/view";
import { findNextMatch, findPreviousMatch, isFindOpen, openFind } from "./find";

const setMark = StateEffect.define<number | null>();

/** Position of the mark while the region is active, or null. Typing or
 *  any other edit deactivates it (transient mark mode). */
export const markField = StateField.define<number | null>({
  create: () => null,
  update(mark, tr) {
    for (const e of tr.effects) if (e.is(setMark)) return e.value;
    if (mark === null) return null;
    if (tr.docChanged) return null;
    return mark;
  },
});

const markActive = (state: EditorState): boolean => state.field(markField, false) != null;

/** A motion that extends the region while the mark is set. */
function motion(move: Command, extend: Command): Command {
  return (view) => (markActive(view.state) ? extend(view) : move(view));
}

// ---- Kill ring -------------------------------------------------------------

const KILL_RING_SIZE = 60;
const killRing: string[] = [];
/** Where the last kill ended, so an immediately following kill appends. */
let lastKill: { view: EditorView; pos: number; doc: unknown } | null = null;
/** The range the last yank inserted, for yank-pop. */
let lastYank: { view: EditorView; from: number; to: number; index: number; doc: unknown } | null = null;

function pushKill(view: EditorView, text: string, pos: number, prepend = false): void {
  const appending = lastKill && lastKill.view === view && lastKill.doc === view.state.doc && lastKill.pos === pos;
  if (appending && killRing.length) {
    killRing[0] = prepend ? text + killRing[0] : killRing[0] + text;
  } else {
    killRing.unshift(text);
    if (killRing.length > KILL_RING_SIZE) killRing.pop();
  }
  // Share with other applications; failures (no permission) are harmless.
  void navigator.clipboard?.writeText(killRing[0]!).catch(() => {});
}

function kill(view: EditorView, from: number, to: number, backward = false): boolean {
  if (from === to || view.state.readOnly) return false;
  pushKill(view, view.state.sliceDoc(from, to), backward ? to : from, backward);
  view.dispatch({
    changes: { from, to },
    selection: EditorSelection.cursor(from),
    effects: setMark.of(null),
    scrollIntoView: true,
    userEvent: "delete.cut",
  });
  lastKill = { view, pos: from, doc: view.state.doc };
  return true;
}

/** C-k: kill to the end of the line, or the line break at the end. */
export const killLine: Command = (view) => {
  const head = view.state.selection.main.head;
  const line = view.state.doc.lineAt(head);
  const rest = view.state.sliceDoc(head, line.to);
  const to = /^\s*$/.test(rest) && line.to < view.state.doc.length ? line.to + 1 : line.to;
  return kill(view, head, to);
};

/** C-w: kill the region (or the selection). */
export const killRegion: Command = (view) => {
  const { from, to } = view.state.selection.main;
  return kill(view, from, to);
};

/** M-d / M-Backspace: kill a word forward or backward. */
function killWord(forward: boolean): Command {
  return (view) => {
    const head = view.state.selection.main.head;
    const target = view.moveByGroup(EditorSelection.cursor(head), forward).head;
    return forward ? kill(view, head, target) : kill(view, target, head, true);
  };
}

/** M-w: copy the region to the kill ring and deactivate the mark. */
export const copyRegion: Command = (view) => {
  const { from, to } = view.state.selection.main;
  if (from === to) return false;
  lastKill = null;
  pushKill(view, view.state.sliceDoc(from, to), -1);
  view.dispatch({ selection: EditorSelection.cursor(view.state.selection.main.head), effects: setMark.of(null) });
  return true;
};

/** C-y: insert the most recent kill. */
export const yank: Command = (view) => {
  const text = killRing[0];
  if (text === undefined || view.state.readOnly) return false;
  const { from, to } = view.state.selection.main;
  view.dispatch({
    changes: { from, to, insert: text },
    selection: EditorSelection.cursor(from + text.length),
    effects: setMark.of(null),
    scrollIntoView: true,
    userEvent: "input.paste",
  });
  lastYank = { view, from, to: from + text.length, index: 0, doc: view.state.doc };
  return true;
};

/** M-y: right after a yank, replace it with the previous kill. */
export const yankPop: Command = (view) => {
  if (!lastYank || lastYank.view !== view || lastYank.doc !== view.state.doc || killRing.length < 2) return false;
  const index = (lastYank.index + 1) % killRing.length;
  const text = killRing[index]!;
  const { from, to } = lastYank;
  view.dispatch({
    changes: { from, to, insert: text },
    selection: EditorSelection.cursor(from + text.length),
    scrollIntoView: true,
    userEvent: "input.paste",
  });
  lastYank = { view, from, to: from + text.length, index, doc: view.state.doc };
  return true;
};

/** For tests. */
export function killRingContents(): readonly string[] {
  return killRing;
}

export function clearKillRing(): void {
  killRing.length = 0;
  lastKill = null;
  lastYank = null;
}

// ---- Mark ------------------------------------------------------------------

/** C-SPC: set the mark at point (activating the region). */
export const setMarkCommand: Command = (view) => {
  const head = view.state.selection.main.head;
  view.dispatch({ selection: EditorSelection.cursor(head), effects: setMark.of(head) });
  return true;
};

/** C-x C-x: swap point and mark. */
export const exchangePointAndMark: Command = (view) => {
  const { anchor, head } = view.state.selection.main;
  if (anchor === head && !markActive(view.state)) return false;
  view.dispatch({ selection: EditorSelection.single(head, anchor), effects: setMark.of(head), scrollIntoView: true });
  return true;
};

/** C-g: deactivate the mark and collapse the selection. */
export const keyboardQuit: Command = (view) => {
  const sel = view.state.selection;
  view.dispatch({
    selection: EditorSelection.cursor(sel.main.head),
    effects: setMark.of(null),
  });
  return true;
};

/** C-x h: select the whole buffer as the region. */
const markWholeBuffer: Command = (view) => {
  selectAll(view);
  view.dispatch({ effects: setMark.of(0) });
  return true;
};

/** C-l: scroll so the cursor line is centred. */
const recenter: Command = (view) => {
  view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: "center" }) });
  return true;
};

/** M-u / M-l / M-c: change the case of the next word. */
function caseWord(change: (word: string) => string): Command {
  return (view) => {
    if (view.state.readOnly) return false;
    const head = view.state.selection.main.head;
    const end = view.moveByGroup(EditorSelection.cursor(head), true).head;
    if (end === head) return false;
    const insert = change(view.state.sliceDoc(head, end));
    view.dispatch({ changes: { from: head, to: end, insert }, selection: EditorSelection.cursor(end), userEvent: "input" });
    return true;
  };
}

const capitalize = (w: string) => w.toLowerCase().replace(/\p{L}/u, (c) => c.toUpperCase());

interface EmacsCommand {
  title: string;
  category: string;
  run: Command;
}

/** Named Emacs commands, registered with the editor commands. */
export const EMACS_COMMANDS: Record<string, EmacsCommand> = {
  "emacs.forwardChar": { title: "Emacs: Forward Char", category: "Emacs", run: motion(cursorCharRight, selectCharRight) },
  "emacs.backwardChar": { title: "Emacs: Backward Char", category: "Emacs", run: motion(cursorCharLeft, selectCharLeft) },
  "emacs.nextLine": { title: "Emacs: Next Line", category: "Emacs", run: motion(cursorLineDown, selectLineDown) },
  "emacs.previousLine": { title: "Emacs: Previous Line", category: "Emacs", run: motion(cursorLineUp, selectLineUp) },
  "emacs.beginningOfLine": { title: "Emacs: Beginning of Line", category: "Emacs", run: motion(cursorLineStart, selectLineStart) },
  "emacs.endOfLine": { title: "Emacs: End of Line", category: "Emacs", run: motion(cursorLineEnd, selectLineEnd) },
  "emacs.forwardWord": { title: "Emacs: Forward Word", category: "Emacs", run: motion(cursorGroupForward, selectGroupForward) },
  "emacs.backwardWord": { title: "Emacs: Backward Word", category: "Emacs", run: motion(cursorGroupBackward, selectGroupBackward) },
  "emacs.scrollUp": { title: "Emacs: Scroll Up (Page Down)", category: "Emacs", run: motion(cursorPageDown, selectPageDown) },
  "emacs.scrollDown": { title: "Emacs: Scroll Down (Page Up)", category: "Emacs", run: motion(cursorPageUp, selectPageUp) },
  "emacs.beginningOfBuffer": { title: "Emacs: Beginning of Buffer", category: "Emacs", run: motion(cursorDocStart, selectDocStart) },
  "emacs.endOfBuffer": { title: "Emacs: End of Buffer", category: "Emacs", run: motion(cursorDocEnd, selectDocEnd) },
  "emacs.deleteChar": { title: "Emacs: Delete Char", category: "Emacs", run: deleteCharForward },
  "emacs.killLine": { title: "Emacs: Kill Line", category: "Emacs", run: killLine },
  "emacs.killRegion": { title: "Emacs: Kill Region", category: "Emacs", run: killRegion },
  "emacs.killWord": { title: "Emacs: Kill Word", category: "Emacs", run: killWord(true) },
  "emacs.backwardKillWord": { title: "Emacs: Backward Kill Word", category: "Emacs", run: killWord(false) },
  "emacs.copyRegion": { title: "Emacs: Copy Region (kill-ring-save)", category: "Emacs", run: copyRegion },
  "emacs.yank": { title: "Emacs: Yank", category: "Emacs", run: yank },
  "emacs.yankPop": { title: "Emacs: Yank Pop", category: "Emacs", run: yankPop },
  "emacs.setMark": { title: "Emacs: Set Mark", category: "Emacs", run: setMarkCommand },
  "emacs.exchangePointAndMark": { title: "Emacs: Exchange Point and Mark", category: "Emacs", run: exchangePointAndMark },
  "emacs.markWholeBuffer": { title: "Emacs: Mark Whole Buffer", category: "Emacs", run: markWholeBuffer },
  "emacs.keyboardQuit": { title: "Emacs: Keyboard Quit", category: "Emacs", run: keyboardQuit },
  "emacs.recenter": { title: "Emacs: Recenter", category: "Emacs", run: recenter },
  "emacs.transposeChars": { title: "Emacs: Transpose Chars", category: "Emacs", run: transposeChars },
  "emacs.openLine": { title: "Emacs: Open Line", category: "Emacs", run: splitLine },
  "emacs.newlineAndIndent": { title: "Emacs: Newline and Indent", category: "Emacs", run: insertNewlineAndIndent },
  "emacs.isearchForward": {
    title: "Emacs: Search Forward",
    category: "Emacs",
    run: (v) => (isFindOpen(v.state) ? findNextMatch(v) : openFind(v)),
  },
  "emacs.isearchBackward": {
    title: "Emacs: Search Backward",
    category: "Emacs",
    run: (v) => (isFindOpen(v.state) ? findPreviousMatch(v) : openFind(v)),
  },
  "emacs.upcaseWord": { title: "Emacs: Upcase Word", category: "Emacs", run: caseWord((w) => w.toUpperCase()) },
  "emacs.downcaseWord": { title: "Emacs: Downcase Word", category: "Emacs", run: caseWord((w) => w.toLowerCase()) },
  "emacs.capitalizeWord": { title: "Emacs: Capitalize Word", category: "Emacs", run: caseWord(capitalize) },
};

/** The editor part of the Emacs profile: the mark. */
export function emacsProfile(): Extension {
  return [markField];
}
