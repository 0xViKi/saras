import { javascript } from "@codemirror/lang-javascript";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { EditorState, type Extension } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { adjacentBookmark, bookmarkLines, bookmarks, setBookmarksEffect, toggleBookmarkEffect } from "./bookmarks";
import { detectLanguage, languageById, loadLanguage } from "./languages";
import { parseRulers } from "./options";
import { hasSnippets, snippetsFor } from "./snippets";
import { documentSymbols, symbolPathAt } from "./symbols";

const symbols = (doc: string, lang: Extension) =>
  documentSymbols(EditorState.create({ doc, extensions: lang })).map((s) => `${s.kind}:${s.container.join(".")}${s.container.length ? "." : ""}${s.name}`);

describe("document symbols", () => {
  it("finds TypeScript declarations", () => {
    const doc = [
      "export function greet(name: string) { return name; }",
      "class Box { open() {} close() {} }",
      "interface Shape { area(): number }",
      "type Id = string;",
      "export const answer = 42;",
      "let count = 0;",
      "function outer() { const inner = 1; }",
    ].join("\n");
    expect(symbols(doc, javascript({ typescript: true }))).toEqual([
      "function:greet",
      "class:Box",
      "method:Box.open",
      "method:Box.close",
      "interface:Shape",
      "type:Id",
      "constant:answer",
      "variable:count",
      "function:outer",
    ]);
  });

  it("finds Rust items and nests impl methods", () => {
    const doc = "struct Point { x: i32 }\nimpl Point {\n    fn new() -> Self { todo!() }\n}\nenum E { A }\nfn main() {}\n";
    expect(symbols(doc, rust())).toEqual(["class:Point", "class:impl Point", "method:impl Point.new", "enum:E", "function:main"]);
  });

  it("finds Python classes and methods", () => {
    const doc = "class A:\n    def run(self):\n        pass\n\ndef helper():\n    pass\n";
    expect(symbols(doc, python())).toEqual(["class:A", "method:A.run", "function:helper"]);
  });

  it("lists Markdown headings", () => {
    expect(symbols("# Title\n\ntext\n\n## Part one\n", markdown())).toEqual(["heading:Title", "heading:Part one"]);
  });

  it("finds the symbols enclosing a position", () => {
    const doc = "class A {\n  run() {\n    go();\n  }\n}\n";
    const state = EditorState.create({ doc, extensions: javascript() });
    const syms = documentSymbols(state);
    expect(symbolPathAt(syms, doc.indexOf("go")).map((s) => s.name)).toEqual(["A", "run"]);
    const md = "# A\n## B\ntext\n# C\n";
    const mdSyms = documentSymbols(EditorState.create({ doc: md, extensions: markdown() }));
    expect(symbolPathAt(mdSyms, md.indexOf("text")).map((s) => s.name)).toEqual(["A", "B"]);
    expect(symbolPathAt(mdSyms, md.length - 1).map((s) => s.name)).toEqual(["C"]);
  });

  it("returns nothing without a parser", () => {
    expect(documentSymbols(EditorState.create({ doc: "function x() {}" }))).toEqual([]);
  });
});

describe("languages", () => {
  it("covers the required languages", () => {
    const cases: Record<string, string> = {
      "a.c": "C",
      "a.cpp": "C++",
      "a.cs": "C#",
      "A.java": "Java",
      "a.js": "JavaScript",
      "a.ts": "TypeScript",
      "a.py": "Python",
      "a.rs": "Rust",
      "a.go": "Go",
      "a.php": "PHP",
      "a.rb": "Ruby",
      "a.sh": "Shell",
      "a.zsh": "Shell",
      ".bashrc": "Shell",
      "a.ps1": "PowerShell",
      "a.bat": "Batch",
      "a.cmd": "Batch",
      "a.fish": "Fish",
      "a.md": "Markdown",
      "a.html": "HTML",
      "a.css": "CSS",
      "a.json": "JSON",
      "a.yaml": "YAML",
      "a.toml": "TOML",
      "Cargo.lock": "TOML",
      "a.xml": "XML",
      "a.sql": "SQL",
      "a.pgsql": "PostgreSQL",
      "a.mysql": "MySQL",
    };
    for (const [file, lang] of Object.entries(cases)) expect(detectLanguage(file)?.name, file).toBe(lang);
    expect(detectLanguage("notes.unknownext")).toBeNull();
  });

  it("loads the Batch and Fish grammars", async () => {
    expect(await loadLanguage(languageById("Batch"))).not.toBeNull();
    expect(await loadLanguage(languageById("Fish"))).not.toBeNull();
  });
});

describe("options", () => {
  it("parses ruler lists", () => {
    expect(parseRulers("80, 120")).toEqual([80, 120]);
    expect(parseRulers("120 80 80;abc,-1,0,5000")).toEqual([80, 120]);
    expect(parseRulers("")).toEqual([]);
  });
});

describe("snippets", () => {
  it("provides snippets for common languages", () => {
    for (const lang of ["Rust", "Go", "Python", "Shell", "SQL", "PostgreSQL", "Markdown"]) expect(hasSnippets(lang), lang).toBe(true);
    expect(snippetsFor("Rust").map((s) => s.label)).toContain("fn");
    expect(snippetsFor("Plain Text")).toEqual([]);
  });
});

describe("bookmarks", () => {
  it("toggles, follows edits and cycles", () => {
    let state = EditorState.create({ doc: "a\nb\nc\nd\n", extensions: bookmarks() });
    state = state.update({ effects: [toggleBookmarkEffect.of(2), toggleBookmarkEffect.of(6)] }).state;
    expect(bookmarkLines(state)).toEqual([2, 4]);
    // Inserting a line above moves the bookmarks down.
    state = state.update({ changes: { from: 0, insert: "new\n" } }).state;
    expect(bookmarkLines(state)).toEqual([3, 5]);
    // Toggling an existing bookmark removes it.
    state = state.update({ effects: toggleBookmarkEffect.of(state.doc.line(3).from) }).state;
    expect(bookmarkLines(state)).toEqual([5]);
    state = state.update({ effects: setBookmarksEffect.of([1, 2, 99]) }).state;
    expect(bookmarkLines(state)).toEqual([1, 2]);
    state = state.update({ selection: { anchor: state.doc.line(2).from } }).state;
    expect(adjacentBookmark(state, 1)).toBe(0); // wraps to line 1
    expect(adjacentBookmark(state, -1)).toBe(0);
  });
});
