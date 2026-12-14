import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { changeField, diffLines, lineChanges, revertChange, setChangeBase } from "./changes";

function viewWith(base: string, doc: string, cursorLine: number): EditorView {
  const state = EditorState.create({ doc, extensions: [changeField] });
  const view = new EditorView({ state });
  view.dispatch({ effects: setChangeBase.of(base) });
  view.dispatch({ selection: { anchor: view.state.doc.line(cursorLine).from } });
  return view;
}

describe("change markers", () => {
  it("classifies added, modified and deleted lines", () => {
    expect(diffLines("a\nb\nc\n", "a\nb\nc\n")).toEqual([]);
    expect(diffLines("a\nb\nc", "a\nB\nc")).toEqual([{ kind: "modified", line: 2, lines: 1, baseLine: 2, baseLines: 1 }]);
    expect(diffLines("a\nc", "a\nb1\nb2\nc")).toEqual([{ kind: "added", line: 2, lines: 2, baseLine: 2, baseLines: 0 }]);
    expect(diffLines("a\nb\nc", "a\nc")).toEqual([{ kind: "deleted", line: 2, lines: 0, baseLine: 2, baseLines: 1 }]);
  });

  it("updates incrementally as the document changes", () => {
    const view = viewWith("one\ntwo\nthree", "one\ntwo\nthree", 1);
    expect(lineChanges(view.state)).toEqual([]);
    view.dispatch({ changes: { from: view.state.doc.line(2).from, insert: "new\n" } });
    expect(lineChanges(view.state).map((c) => [c.kind, c.line, c.lines])).toEqual([["added", 2, 1]]);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "one\ntwo\nthree" } });
    expect(lineChanges(view.state)).toEqual([]);
    view.dispatch({ effects: setChangeBase.of(null) });
    expect(lineChanges(view.state)).toEqual([]);
  });

  it("reverts each kind of change", () => {
    const cases: [string, string, number][] = [
      ["a\nb\nc", "a\nB\nc", 2],
      ["a\nb\nc", "a\nx\ny\nb\nc", 2],
      ["a\nb\nc", "a\nb\nc\nd", 4],
      ["a\nb\nc", "a\nc", 1],
      ["a\nb\nc", "b\nc", 1],
      ["a\nb\nc", "a\nb", 2],
      ["a", "", 1],
      ["", "x\ny", 1],
    ];
    for (const [base, doc, line] of cases) {
      const view = viewWith(base, doc, line);
      expect(revertChange(view), `${JSON.stringify(doc)}`).toBe(true);
      expect(view.state.doc.toString(), `${JSON.stringify(doc)}`).toBe(base);
    }
  });
});
