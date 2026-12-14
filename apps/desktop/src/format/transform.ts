/**
 * Formatting and minification (run inside the formatting worker): Prettier
 * for formatting; Terser, csso and html-minifier-terser for minification.
 * Formatters load on first use. Results are minimal edits so the editor
 * keeps cursors, folds and marks, and the change is one undo step.
 */
import { diff } from "@codemirror/merge";
import type { Plugin } from "prettier";
import { MINIFIERS, PRETTIER_PARSERS, RANGE_PARSERS } from "./languages";
import type { TextEdit, WorkerRequest, WorkerResponse } from "./protocol";

const plugin = (p: Promise<unknown>) => p.then((m) => ((m as { default?: Plugin }).default ?? m) as Plugin);

const PLUGINS: Record<string, () => Promise<Plugin>[]> = {
  babel: () => [plugin(import("prettier/plugins/babel")), plugin(import("prettier/plugins/estree"))],
  typescript: () => [plugin(import("prettier/plugins/typescript")), plugin(import("prettier/plugins/estree"))],
  json: () => [plugin(import("prettier/plugins/babel")), plugin(import("prettier/plugins/estree"))],
  css: () => [plugin(import("prettier/plugins/postcss"))],
  scss: () => [plugin(import("prettier/plugins/postcss"))],
  less: () => [plugin(import("prettier/plugins/postcss"))],
  // Embedded <script> and <style> need the JS and CSS plugins too.
  html: () => [plugin(import("prettier/plugins/html")), plugin(import("prettier/plugins/babel")), plugin(import("prettier/plugins/estree")), plugin(import("prettier/plugins/postcss"))],
  vue: () => [plugin(import("prettier/plugins/html")), plugin(import("prettier/plugins/babel")), plugin(import("prettier/plugins/estree")), plugin(import("prettier/plugins/postcss"))],
  markdown: () => [plugin(import("prettier/plugins/markdown")), plugin(import("prettier/plugins/babel")), plugin(import("prettier/plugins/estree"))],
  yaml: () => [plugin(import("prettier/plugins/yaml"))],
};

/** Options a project config may set (others could change behaviour in
 *  ways the editor does not expect, e.g. plugins or file paths). */
const PROJECT_KEYS = new Set([
  "printWidth",
  "tabWidth",
  "useTabs",
  "semi",
  "singleQuote",
  "jsxSingleQuote",
  "quoteProps",
  "trailingComma",
  "bracketSpacing",
  "bracketSameLine",
  "objectWrap",
  "arrowParens",
  "proseWrap",
  "htmlWhitespaceSensitivity",
  "vueIndentScriptAndStyle",
  "embeddedLanguageFormatting",
  "singleAttributePerLine",
  "experimentalTernaries",
  "experimentalOperatorPosition",
]);

async function prettify(req: WorkerRequest): Promise<string> {
  const parser = PRETTIER_PARSERS[req.language];
  if (!parser) throw new Error(`${req.language} has no built-in formatter`);
  const [{ format }, plugins] = await Promise.all([import("prettier/standalone"), Promise.all(PLUGINS[parser]!())]);
  const project = Object.fromEntries(Object.entries(req.prettier.project ?? {}).filter(([k]) => PROJECT_KEYS.has(k)));
  const { project: _p, ...base } = req.prettier;
  const range = req.range && RANGE_PARSERS.has(parser) ? { rangeStart: req.range.from, rangeEnd: req.range.to } : {};
  return format(req.text, { ...base, ...project, ...range, parser, plugins, endOfLine: "lf" });
}

/** JSON without insignificant whitespace. Validates first; numbers and
 *  strings are copied as written (no re-serialisation, so no precision
 *  loss or escape changes). */
export function minifyJson(text: string): string {
  JSON.parse(text);
  let out = "";
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < n && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i++;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

async function minifyJs(text: string): Promise<string> {
  const { minify } = await import("terser");
  // Defaults only: Terser's "unsafe" transforms stay off, and top-level
  // names are kept (other scripts may use them).
  const r = await minify(text, { compress: true, mangle: true, module: /^\s*(import|export)\b/m.test(text), format: { comments: /^!|@license|@preserve/ } });
  if (r.code === undefined) throw new Error("Terser produced no output");
  return r.code;
}

async function minifyCss(text: string): Promise<string> {
  const { minify } = await import("csso");
  // Restructuring merges rules, which can reorder declarations; keep it off.
  return minify(text, { restructure: false, comments: "exclamation" }).css;
}

async function minifyHtml(text: string): Promise<string> {
  const { minify } = await import("html-minifier-terser");
  // Whitespace before the first and after the last tag is never rendered.
  const out = await minify(text, {
    collapseWhitespace: true,
    // Keep one space where whitespace was, so inline layout is unchanged.
    conservativeCollapse: true,
    removeComments: true,
    minifyCSS: (css: string) => {
      try {
        return cssoSync(css);
      } catch {
        return css;
      }
    },
    // Terser, for <script> blocks and event handler attributes.
    minifyJS: true,
    caseSensitive: true,
    keepClosingSlash: true,
  });
  return out.trim();
}

let cssoMinify: ((css: string, o: object) => { css: string }) | null = null;
function cssoSync(css: string): string {
  return cssoMinify ? cssoMinify(css, { restructure: false, comments: "exclamation" }).css : css;
}

async function minify(req: WorkerRequest): Promise<string> {
  const m = MINIFIERS[req.language];
  if (!m) throw new Error(`${req.language} cannot be minified safely`);
  switch (m.id) {
    case "json":
      return minifyJson(req.text);
    case "terser":
      return minifyJs(req.text);
    case "csso":
      return minifyCss(req.text);
    case "html":
      if (!cssoMinify) cssoMinify = (await import("csso")).minify;
      return minifyHtml(req.text);
  }
}

/** Minimal edits from `a` to `b`. Very different texts are replaced whole. */
export function editsBetween(a: string, b: string): TextEdit[] {
  if (a === b) return [];
  const changes = diff(a, b, { scanLimit: 5000, timeout: 1000 });
  if (changes.length > 50000) return [{ from: 0, to: a.length, insert: b }];
  return changes.map((c) => ({ from: c.fromA, to: c.toA, insert: b.slice(c.fromB, c.toB) }));
}

function isSyntaxError(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  return e.name === "SyntaxError" || /loc|line \d|Unexpected|Unterminated|Parse/i.test(e.message);
}

export async function handleRequest(req: WorkerRequest): Promise<WorkerResponse> {
  const start = performance.now();
  try {
    const out = req.op === "format" ? await prettify(req) : await minify(req);
    return { id: req.id, ok: true, edits: editsBetween(req.text, out), length: out.length, ms: performance.now() - start };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { id: req.id, ok: false, error: message.split("\n").slice(0, 12).join("\n"), syntax: isSyntaxError(err) };
  }
}
