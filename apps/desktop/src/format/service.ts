/**
 * Formatting and minification of documents: picks a formatter, runs it off
 * the UI thread, optionally previews the change, and applies it as one
 * undoable edit. Nothing is applied if the document changed meanwhile.
 */
import { closeDoc, docTitle, findDocByPath, getDoc, openFile, saveDoc, type DocMeta } from "../documents";
import { saveHooks } from "../documents/save";
import { ipc } from "../ipc/client";
import { basename, dirname, isWithin, join } from "../lib/paths";
import { canLspFormat, lspFormattingEdits, attachedServer } from "../lsp/manager";
import { getSetting } from "../settings/store";
import { registry } from "../state/docRegistry";
import { useWorkspace } from "../state/workspace";
import { ask, toast } from "../state/ui";
import { CancelledError, runTransform, useFormatBusy } from "./client";
import { canMinify, canPrettify, MINIFIERS, PRETTIER_PARSERS, RANGE_PARSERS } from "./languages";
import { showPreview } from "./preview";
import type { PrettierOptions, TextEdit } from "./protocol";

/** Larger documents are not formatted (Prettier holds the whole AST). */
export const MAX_FORMAT_CHARS = 10 * 1024 * 1024;

type Formatter = { kind: "prettier" } | { kind: "lsp"; name: string };

/** The formatter for a document, by the `format.provider` setting. */
export function formatterFor(doc: DocMeta, range = false): Formatter | null {
  const provider = getSetting("format.provider");
  const prettier = canPrettify(doc.languageId) && (!range || RANGE_PARSERS.has(PRETTIER_PARSERS[doc.languageId]!));
  const lsp = canLspFormat(doc.id, range);
  const lspF: Formatter | null = lsp ? { kind: "lsp", name: attachedServer(doc.id)?.def.name ?? "Language server" } : null;
  if (provider === "prettier") return prettier ? { kind: "prettier" } : null;
  if (provider === "languageServer") return lspF ?? (prettier ? { kind: "prettier" } : null);
  return prettier ? { kind: "prettier" } : lspF;
}

// ---------------------------------------------------------------------------
// Prettier options

async function readJson(path: string): Promise<unknown | undefined> {
  try {
    const f = await ipc.readTextFile(path, undefined, 256 * 1024);
    return JSON.parse(f.content);
  } catch {
    return undefined;
  }
}

/** Layout options from the nearest JSON Prettier config, if any. */
async function projectConfig(path: string | null): Promise<Record<string, unknown> | undefined> {
  const root = useWorkspace.getState().root;
  if (!path || !getSetting("format.useProjectConfig")) return undefined;
  let dir = dirname(path);
  for (let depth = 0; depth < 40; depth++) {
    for (const name of [".prettierrc", ".prettierrc.json"]) {
      const v = await readJson(join(dir, name));
      if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
    }
    const pkg = (await readJson(join(dir, "package.json"))) as { prettier?: unknown } | undefined;
    if (pkg?.prettier && typeof pkg.prettier === "object") return pkg.prettier as Record<string, unknown>;
    const up = dirname(dir);
    if (up === dir || (root && !isWithin(root, up))) break;
    dir = up;
  }
  return undefined;
}

async function prettierOptions(doc: DocMeta): Promise<PrettierOptions> {
  return {
    printWidth: getSetting("format.printWidth"),
    tabWidth: getSetting("editor.tabSize"),
    useTabs: !getSetting("editor.insertSpaces"),
    semi: getSetting("format.semi"),
    singleQuote: getSetting("format.singleQuote"),
    trailingComma: getSetting("format.trailingComma") as PrettierOptions["trailingComma"],
    project: await projectConfig(doc.path),
  };
}

// ---------------------------------------------------------------------------
// Running

export interface TransformOptions {
  /** Format the selection only. */
  selection?: boolean;
  /** Override the `format.preview` setting. */
  preview?: boolean;
  /** No messages for "nothing to do" or unsupported languages. */
  quiet?: boolean;
}

function applyEdits(text: string, edits: TextEdit[]): string {
  let out = text;
  for (const e of [...edits].sort((a, b) => b.from - a.from)) out = out.slice(0, e.from) + e.insert + out.slice(e.to);
  return out;
}

/** Apply edits computed for `snapshot`, unless the document changed since. */
async function finish(id: string, snapshot: ReturnType<typeof registry.state>, edits: TextEdit[], what: string, preview: boolean, quiet: boolean): Promise<boolean> {
  const doc = getDoc(id);
  if (!doc || !snapshot) return false;
  if (!edits.length) {
    if (!quiet) toast("info", what === "Minify" ? "Already minified" : "Already formatted");
    return true;
  }
  if (preview) {
    const original = snapshot.doc.toString();
    const ok = await showPreview({
      title: `${what}: ${docTitle(doc)}`,
      detail: `${edits.length} change${edits.length > 1 ? "s" : ""}. Apply them to the document? (You can undo afterwards.)`,
      original,
      modified: applyEdits(original, edits),
      languageId: doc.languageId,
    });
    if (!ok) return false;
  }
  if (registry.state(id)?.doc !== snapshot.doc) {
    toast("warning", `${what} was not applied`, "The document changed while it was being processed. Run it again.");
    return false;
  }
  const changes = [...edits].sort((a, b) => a.from - b.from);
  registry.dispatch(id, { changes, userEvent: what === "Minify" ? "input.minify" : "input.format" });
  return true;
}

function report(what: string, doc: DocMeta, err: unknown, quiet: boolean): void {
  if (err instanceof CancelledError) {
    if (!quiet) toast("info", `${what} cancelled`);
    return;
  }
  const message = err instanceof Error ? err.message : String(err);
  toast("danger", `Could not ${what.toLowerCase()} ${docTitle(doc)}`, message);
}

/** Format a document (or its selection). Resolves to true if it is now
 *  formatted (including when nothing needed to change). */
export async function formatDoc(id: string, opts: TransformOptions = {}): Promise<boolean> {
  const doc = getDoc(id);
  const state = registry.state(id);
  if (!doc || doc.status !== "ready" || !state) return false;
  let range = opts.selection ? { from: state.selection.main.from, to: state.selection.main.to } : undefined;
  if (range && range.from === range.to) range = undefined;
  const formatter = formatterFor(doc, !!range);
  if (!formatter) {
    if (!opts.quiet) {
      toast(
        "info",
        `No formatter for ${doc.languageId}${range ? " selections" : ""}`,
        range
          ? "Formatting a selection is supported for JavaScript, TypeScript, CSS, SCSS, LESS and JSON, or by a language server that offers it."
          : "The built-in Prettier formats JavaScript, TypeScript, JSON, CSS, SCSS, LESS, HTML, Vue, Markdown and YAML. Start a language server for other languages.",
      );
    }
    return false;
  }
  if (state.doc.length > MAX_FORMAT_CHARS) {
    if (!opts.quiet) toast("warning", "The document is too large to format", `Formatting is limited to ${MAX_FORMAT_CHARS / 1024 / 1024} MB of text.`);
    return false;
  }
  const preview = opts.preview ?? getSetting("format.preview") === "always";
  const what = range ? "Format Selection" : "Format";
  try {
    let edits: TextEdit[];
    if (formatter.kind === "lsp") {
      const r = await lspFormattingEdits(id, { tabSize: getSetting("editor.tabSize"), insertSpaces: getSetting("editor.insertSpaces"), range });
      if (!r) throw new Error(`${formatter.name} cannot format this document.`);
      edits = r;
    } else {
      const res = await runTransform(
        { op: "format", language: doc.languageId, text: state.doc.toString(), range, prettier: await prettierOptions(doc) },
        `Formatting ${docTitle(doc)}`,
      );
      if (!res.ok) {
        if (!opts.quiet || !res.syntax) toast(res.syntax ? "warning" : "danger", `Could not format ${docTitle(doc)}`, res.syntax ? `The file has a syntax error, so it was left unchanged.\n${res.error}` : res.error);
        return false;
      }
      edits = res.edits;
    }
    return await finish(id, state, edits, "Format", preview, !!opts.quiet);
  } catch (err) {
    report(what, doc, err, !!opts.quiet);
    return false;
  }
}

/** Minify a document with a language-aware minifier. */
export async function minifyDoc(id: string, opts: TransformOptions = {}): Promise<boolean> {
  const doc = getDoc(id);
  const state = registry.state(id);
  if (!doc || doc.status !== "ready" || !state) return false;
  if (!canMinify(doc.languageId)) {
    toast("info", `${doc.languageId} cannot be minified`, `Minification is offered only where a parser can do it without changing meaning: ${Object.keys(MINIFIERS).join(", ")}.`);
    return false;
  }
  if (state.doc.length > MAX_FORMAT_CHARS) {
    toast("warning", "The document is too large to minify", `Minification is limited to ${MAX_FORMAT_CHARS / 1024 / 1024} MB of text.`);
    return false;
  }
  const preview = opts.preview ?? getSetting("format.preview") !== "never";
  try {
    const res = await runTransform({ op: "minify", language: doc.languageId, text: state.doc.toString(), prettier: await prettierOptions(doc) }, `Minifying ${docTitle(doc)}`);
    if (!res.ok) {
      toast(res.syntax ? "warning" : "danger", `Could not minify ${docTitle(doc)}`, res.syntax ? `The file has a syntax error, so it was left unchanged.\n${res.error}` : res.error);
      return false;
    }
    return await finish(id, state, res.edits, "Minify", preview, false);
  } catch (err) {
    report("Minify", doc, err, false);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Format on save

saveHooks.beforeSave = async (id, opts) => {
  if (opts.quiet || !getSetting("editor.formatOnSave")) return;
  const doc = getDoc(id);
  if (!doc || !formatterFor(doc)) return;
  // Never block saving on a slow formatter for long.
  await Promise.race([formatDoc(id, { quiet: true, preview: false }), new Promise((r) => setTimeout(r, 5000))]);
};

// ---------------------------------------------------------------------------
// Whole folder

const PRETTIER_EXTENSIONS = /\.(m?[jt]sx?|cjs|cts|json|css|scss|less|html?|vue|md|markdown|ya?ml)$/i;

let folderCancelled = false;

export function cancelFolderFormat(): void {
  folderCancelled = true;
}

/** Format every supported file in the open folder (with confirmation).
 *  Each file goes through the normal open/save path, so encodings, line
 *  endings and external-change checks apply. Files with unsaved changes
 *  are skipped. */
export async function formatFolder(): Promise<void> {
  const root = useWorkspace.getState().root;
  if (!root) return;
  let files: string[];
  try {
    const idx = await ipc.listWorkspaceFiles(root, false);
    files = idx.files.filter((f) => PRETTIER_EXTENSIONS.test(f) && !/(^|\/)(node_modules|dist|build|target|vendor)\//.test(f) && !/(^|\/)(package-lock\.json|pnpm-lock\.yaml)$/.test(f));
  } catch (err) {
    toast("danger", "Could not list the folder's files", err instanceof Error ? err.message : String(err));
    return;
  }
  if (!files.length) {
    toast("info", "No files to format", "The folder has no files the built-in Prettier formats.");
    return;
  }
  const sep = root.includes("\\") ? "\\" : "/";
  const choice = await ask({
    title: `Format ${files.length} file${files.length > 1 ? "s" : ""} in ${basename(root)}?`,
    message:
      "Each file is formatted with the built-in Prettier and saved. Files with unsaved changes, files with syntax errors and git-ignored, dependency and build folders are skipped. Review the result with Source Control before committing.",
    detail: files.slice(0, 12).join("\n") + (files.length > 12 ? `\n… and ${files.length - 12} more` : ""),
    buttons: [
      { value: "go", label: "Format and Save", variant: "primary" },
      { value: "cancel", label: "Cancel", variant: "ghost" },
    ],
    cancelValue: "cancel",
  });
  if (choice !== "go") return;
  folderCancelled = false;
  const busyId = -Date.now();
  let changed = 0,
    skipped = 0,
    failed = 0;
  try {
    for (let i = 0; i < files.length && !folderCancelled; i++) {
      useFormatBusy.setState((s) => ({ visible: [...s.visible.filter((j) => j.id !== busyId), { id: busyId, label: `Formatting files ${i + 1}/${files.length}` }] }));
      const path = join(root, files[i]!.split("/").join(sep));
      const before = findDocByPath(path);
      if (before?.dirty) {
        skipped++;
        continue;
      }
      const id = await openFile(path, { activate: false });
      if (!id) {
        failed++;
        continue;
      }
      const doc = await waitReady(id);
      if (!doc) {
        skipped++;
      } else {
        const textBefore = registry.state(id)!.doc;
        const ok = await formatDoc(id, { quiet: true, preview: false });
        if (!ok) failed++;
        else if (registry.state(id)!.doc !== textBefore) {
          if (await saveDoc(id, { quiet: true })) changed++;
          else failed++;
        }
      }
      if (!before) await closeDoc(id);
    }
  } finally {
    useFormatBusy.setState((s) => ({ visible: s.visible.filter((j) => j.id !== busyId) }));
  }
  toast(
    failed ? "warning" : "success",
    folderCancelled ? "Folder formatting cancelled" : "Folder formatted",
    `${changed} changed and saved, ${skipped} skipped, ${failed} could not be formatted (usually syntax errors).`,
  );
}

async function waitReady(id: string): Promise<DocMeta | null> {
  const start = performance.now();
  while (performance.now() - start < 10000) {
    const d = getDoc(id);
    if (d?.status === "ready" && registry.has(id)) return d;
    if (!d || d.status === "error" || d.status === "viewer") return null;
    await new Promise((r) => setTimeout(r, 25));
  }
  return null;
}
