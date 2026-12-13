import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history } from "@codemirror/commands";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EMACS_COMMANDS, clearKillRing, emacsProfile, killRingContents } from "./emacs";
import { configureVim, getCM, Vim, vimProfile, type VimMode } from "./vim";

const views: EditorView[] = [];
afterEach(() => views.splice(0).forEach((v) => v.destroy()));

function view(doc: string, profile: unknown, cursor = 0): EditorView {
  const parent = document.createElement("div");
  document.body.append(parent);
  const v = new EditorView({
    parent,
    state: EditorState.create({ doc, selection: EditorSelection.cursor(cursor), extensions: [profile as never, history()] }),
  });
  views.push(v);
  return v;
}

const run = (v: EditorView, id: string) => EMACS_COMMANDS[id]!.run(v);
const text = (v: EditorView) => v.state.doc.toString();
const sel = (v: EditorView) => [v.state.selection.main.anchor, v.state.selection.main.head];

describe("emacs profile", () => {
  beforeEach(clearKillRing);

  it("appends consecutive kills and yanks them back", () => {
    const v = view("one\ntwo\nthree", emacsProfile());
    run(v, "emacs.killLine"); // "one"
    run(v, "emacs.killLine"); // "\n"
    run(v, "emacs.killLine"); // "two"
    expect(text(v)).toBe("\nthree");
    expect(killRingContents()[0]).toBe("one\ntwo");
    run(v, "emacs.endOfBuffer");
    run(v, "emacs.yank");
    expect(text(v)).toBe("\nthreeone\ntwo");
  });

  it("yank-pop cycles through earlier kills", () => {
    const v = view("alpha beta", emacsProfile());
    run(v, "emacs.killWord"); // "alpha"
    run(v, "emacs.forwardChar");
    run(v, "emacs.killWord"); // "beta" (not adjacent: new entry)
    expect(killRingContents().slice(0, 2)).toEqual(["beta", "alpha"]);
    run(v, "emacs.yank");
    expect(text(v)).toBe(" beta");
    run(v, "emacs.yankPop");
    expect(text(v)).toBe(" alpha");
  });

  it("extends the region from the mark and kills it", () => {
    const v = view("hello world", emacsProfile());
    run(v, "emacs.setMark");
    run(v, "emacs.forwardWord");
    expect(sel(v)).toEqual([0, 5]);
    run(v, "emacs.killRegion");
    expect(text(v)).toBe(" world");
    // Without a mark, motions only move.
    run(v, "emacs.endOfLine");
    expect(sel(v)).toEqual([6, 6]);
  });

  it("keyboard quit deactivates the mark; exchange swaps point and mark", () => {
    const v = view("abcdef", emacsProfile());
    run(v, "emacs.setMark");
    run(v, "emacs.forwardChar");
    run(v, "emacs.forwardChar");
    run(v, "emacs.exchangePointAndMark");
    expect(sel(v)).toEqual([2, 0]);
    run(v, "emacs.keyboardQuit");
    run(v, "emacs.forwardChar");
    expect(sel(v)).toEqual([1, 1]);
  });

  it("changes the case of words", () => {
    const v = view("hello WORLD", emacsProfile());
    run(v, "emacs.capitalizeWord");
    run(v, "emacs.downcaseWord");
    expect(text(v)).toBe("Hello world");
  });
});

describe("vim profile", () => {
  const ran: string[] = [];
  const edited: (string | null)[] = [];
  const modes: VimMode[] = [];
  configureVim({
    command: (id) => {
      ran.push(id);
    },
    edit: (p) => edited.push(p),
    modeChanged: (_v, m) => modes.push(m),
  });
  beforeEach(() => {
    ran.length = 0;
    edited.length = 0;
    modes.length = 0;
  });

  const keys = (v: EditorView, seq: string) => {
    const cm = getCM(v)!;
    for (const k of seq) Vim.handleKey(cm, k, "user");
  };

  it("runs operators with motions and text objects", async () => {
    const v = view("foo bar baz", vimProfile());
    await Promise.resolve();
    keys(v, "dw");
    expect(text(v)).toBe("bar baz");
    keys(v, "w");
    keys(v, "ciw");
    expect(text(v)).toBe("bar ");
    expect(modes.at(-1)).toBe("INSERT");
    Vim.handleKey(getCM(v)!, "<Esc>", "user");
    expect(modes.at(-1)).toBe("NORMAL");
    keys(v, "u");
    expect(text(v)).toBe("bar baz");
  });

  it("maps Ex commands to application commands", async () => {
    const v = view("x", vimProfile());
    const cm = getCM(v)! as Parameters<typeof Vim.handleEx>[0];
    const tick = () => new Promise((r) => setTimeout(r, 0));
    for (const ex of ["w", "wq", "vs", "e src/main.rs", "e"]) {
      Vim.handleEx(cm, ex);
      await tick();
    }
    expect(ran).toEqual(["file.save", "file.save", "editor.close", "editor.splitRight"]);
    expect(edited).toEqual(["src/main.rs", null]);
  });

  it("reports visual modes", async () => {
    const v = view("a\nb", vimProfile());
    await Promise.resolve();
    keys(v, "V");
    expect(modes.at(-1)).toBe("VISUAL LINE");
  });
});
