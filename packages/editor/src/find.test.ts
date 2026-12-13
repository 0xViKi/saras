import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import {
  countMatches,
  findAndReplace,
  findNextMatch,
  findPreviousMatch,
  openFind,
  replaceAllMatches,
  replaceNextMatch,
  selectAllMatches,
  setFindOptions,
  toggleFindInSelection,
  type FindOptions,
} from "./find";

const views: EditorView[] = [];
afterEach(() => views.splice(0).forEach((v) => v.destroy()));

function view(doc: string, options: Partial<FindOptions> = {}, selection?: EditorSelection): EditorView {
  const parent = document.createElement("div");
  document.body.append(parent);
  const v = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      selection,
      extensions: [findAndReplace(), EditorState.allowMultipleSelections.of(true)],
    }),
  });
  v.dispatch({ effects: setFindOptions.of({ open: true, ...options }) });
  views.push(v);
  return v;
}

const sel = (v: EditorView) => [v.state.selection.main.from, v.state.selection.main.to];

describe("find and replace", () => {
  it("counts matches and tracks the current one", () => {
    const v = view("foo Foo foo", { search: "foo" });
    expect(countMatches(v.state)).toEqual({ total: 3, current: 0, partial: false });
    findNextMatch(v);
    expect(sel(v)).toEqual([0, 3]);
    expect(countMatches(v.state).current).toBe(1);
    v.dispatch({ effects: setFindOptions.of({ caseSensitive: true }) });
    expect(countMatches(v.state).total).toBe(2);
  });

  it("wraps around in both directions", () => {
    const v = view("ab ab ab", { search: "ab" }, EditorSelection.single(6, 8));
    findNextMatch(v);
    expect(sel(v)).toEqual([0, 2]);
    findPreviousMatch(v);
    expect(sel(v)).toEqual([6, 8]);
  });

  it("whole word and regex with capture groups", () => {
    const v = view("let a1 = b2; cat", { search: "(\\w)(\\d)", regexp: true, replace: "$2$1" });
    expect(replaceAllMatches(v)).toBe(2);
    expect(v.state.doc.toString()).toBe("let 1a = 2b; cat");
    const w = view("cat concat cat", { search: "cat", wholeWord: true });
    expect(countMatches(w.state).total).toBe(2);
  });

  it("finds across lines with \\n outside regex mode", () => {
    const v = view("one\ntwo\none\nthree", { search: "one\\ntwo", replace: "1\\n2" });
    expect(countMatches(v.state).total).toBe(1);
    replaceAllMatches(v);
    expect(v.state.doc.toString()).toBe("1\n2\none\nthree");
  });

  it("replaces one match at a time and moves on", () => {
    const v = view("x x x", { search: "x", replace: "yy" });
    replaceNextMatch(v); // selects the first match
    replaceNextMatch(v); // replaces it, selects the next
    expect(v.state.doc.toString()).toBe("yy x x");
    expect(sel(v)).toEqual([3, 4]);
  });

  it("limits find and replace to the selection", () => {
    const v = view("a a | a a", { search: "a", replace: "b" }, EditorSelection.single(0, 4));
    expect(toggleFindInSelection(v)).toBe(true);
    expect(countMatches(v.state).total).toBe(2);
    replaceAllMatches(v);
    expect(v.state.doc.toString()).toBe("b b | a a");
    toggleFindInSelection(v);
    expect(countMatches(v.state).total).toBe(2);
  });

  it("selects all matches as cursors", () => {
    const v = view("k1 k2 k3", { search: "k\\d", regexp: true });
    selectAllMatches(v);
    expect(v.state.selection.ranges.map((r) => [r.from, r.to])).toEqual([[0, 2], [3, 5], [6, 8]]);
  });

  it("ignores empty matches and invalid patterns", () => {
    const v = view("aaa", { search: "x*", regexp: true });
    expect(countMatches(v.state).total).toBe(0);
    v.dispatch({ effects: setFindOptions.of({ search: "(" }) });
    expect(countMatches(v.state).total).toBe(0);
    expect(replaceAllMatches(v)).toBe(0);
  });

  it("seeds the search from a one-line selection and shows the panel", () => {
    const v = view("hello world", {}, EditorSelection.single(6, 11));
    v.dispatch({ effects: setFindOptions.of({ open: false }) });
    openFind(v);
    const input = v.dom.querySelector<HTMLInputElement>("[data-field=find]");
    expect(input?.value).toBe("world");
    expect(v.dom.querySelector(".cm-saras-find__count")?.textContent).toBe("1 of 1");
  });
});
