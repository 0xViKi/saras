// @vitest-environment node
import { describe, expect, it } from "vitest";
import { editsBetween, handleRequest, minifyJson } from "./transform";
import type { PrettierOptions, TextEdit, WorkerRequest } from "./protocol";

const prettier: PrettierOptions = { printWidth: 80, tabWidth: 2, useTabs: false, semi: true, singleQuote: false, trailingComma: "all" };
const apply = (text: string, edits: TextEdit[]) => {
  let out = text;
  for (const e of [...edits].sort((a, b) => b.from - a.from)) out = out.slice(0, e.from) + e.insert + out.slice(e.to);
  return out;
};
async function run(op: WorkerRequest["op"], language: string, text: string, extra: Partial<WorkerRequest> = {}) {
  const res = await handleRequest({ id: 1, op, language, text, prettier, ...extra });
  if (!res.ok) throw new Error(res.error);
  return apply(text, res.edits);
}

describe("formatting", () => {
  it("formats JavaScript, TypeScript, CSS, HTML, JSON, YAML and Markdown", async () => {
    expect(await run("format", "JavaScript", "const a={b:1,c:[1,2]}")).toBe("const a = { b: 1, c: [1, 2] };\n");
    expect(await run("format", "TypeScript", "function f(x:number):string{return String(x)}")).toBe("function f(x: number): string {\n  return String(x);\n}\n");
    expect(await run("format", "CSS", "a{color:red;margin:0}")).toBe("a {\n  color: red;\n  margin: 0;\n}\n");
    expect(await run("format", "JSON", '{"a":1,"b":[true,null]}')).toBe('{ "a": 1, "b": [true, null] }\n');
    expect(await run("format", "YAML", "a:   1\nb:\n    - x\n")).toBe("a: 1\nb:\n  - x\n");
    expect(await run("format", "Markdown", "# Title\n* one\n* two\n")).toBe("# Title\n\n- one\n- two\n");
    expect(await run("format", "HTML", "<div><p>hi</p></div>")).toBe("<div><p>hi</p></div>\n");
  });

  it("honours options and a project config", async () => {
    const out = await run("format", "JavaScript", 'const a = "x"', { prettier: { ...prettier, semi: false, project: { singleQuote: true, plugins: ["x"] } } });
    expect(out).toBe("const a = 'x'\n");
    expect(await run("format", "JavaScript", "if(a){b()}", { prettier: { ...prettier, useTabs: true } })).toBe("if (a) {\n\tb();\n}\n");
  });

  it("formats only the selected range where supported", async () => {
    const text = "const a={b:1}\nconst c={d:2}\n";
    expect(await run("format", "JavaScript", text, { range: { from: 0, to: 13 } })).toBe("const a = { b: 1 };\nconst c={d:2}\n");
  });

  it("reports syntax errors without changing anything", async () => {
    const res = await handleRequest({ id: 7, op: "format", language: "JavaScript", text: "const = ;", prettier });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.syntax).toBe(true);
  });

  it("refuses languages without a formatter or safe minifier", async () => {
    expect((await handleRequest({ id: 1, op: "format", language: "Rust", text: "fn main(){}", prettier })).ok).toBe(false);
    expect((await handleRequest({ id: 1, op: "minify", language: "TypeScript", text: "let a: number = 1", prettier })).ok).toBe(false);
    expect((await handleRequest({ id: 1, op: "minify", language: "Python", text: "x = 1", prettier })).ok).toBe(false);
  });
});

describe("minification", () => {
  it("strips JSON whitespace without re-serialising values", () => {
    expect(minifyJson('{\n  "a b": "x  y\\" z",\n  "n": 12345678901234567890, "f": 1.50\n}\n')).toBe('{"a b":"x  y\\" z","n":12345678901234567890,"f":1.50}');
    expect(() => minifyJson("{a:1}")).toThrow();
  });

  it("minifies JavaScript with Terser and keeps behaviour", async () => {
    const src = "function add(first, second) {\n  // sum\n  return first + second;\n}\nconsole.log(add(1, 2));\n";
    const out = await run("minify", "JavaScript", src);
    expect(out.length).toBeLessThan(src.length * 0.7);
    expect(out).toContain("function add(");
    const logs: unknown[] = [];
    new Function("console", out)({ log: (v: unknown) => logs.push(v) });
    expect(logs).toEqual([3]);
  });

  it("minifies CSS and HTML", async () => {
    expect(await run("minify", "CSS", "a {\n  color: #ff0000;\n  margin: 0px;\n}\n/* note */\n")).toBe("a{color:red;margin:0}");
    const html = '<!-- c -->\n<div class="x">\n   <span>a</span>  <b>b</b>\n<pre>  keep   this  </pre>\n<style> a { color: red; } </style>\n<script> var x = 1 + 2; console.log(x); </script></div>\n';
    const out = await run("minify", "HTML", html);
    expect(out).not.toContain("<!--");
    expect(out).toContain("<pre>  keep   this  </pre>");
    expect(out).toContain("<span>a</span> <b>b</b>");
    expect(out).toContain("<style>a{color:red}</style>");
    expect(out).not.toContain("var x = 1 + 2");
  });
});

describe("editsBetween", () => {
  it("produces small edits that rebuild the target", () => {
    const a = "line one\nline two\nline three\n";
    const b = "line one\nline 2\nline three\nfour\n";
    const edits = editsBetween(a, b);
    expect(apply(a, edits)).toBe(b);
    expect(edits.reduce((n, e) => n + e.insert.length, 0)).toBeLessThan(b.length);
    expect(editsBetween(a, a)).toEqual([]);
  });
});
