/**
 * Context the user attaches to an AI message. Each item is a snapshot of
 * exactly the text that will be sent, taken when the user adds it, so what
 * the chip shows is what the provider receives. Nothing is attached
 * without a user action.
 */
import { docTitle, getDoc, useDocs } from "../documents";
import { ipc } from "../ipc/client";
import { useLsp } from "../lsp/manager";
import { getSetting } from "../settings/store";
import { registry } from "../state/docRegistry";
import { terminalContext } from "../state/terminal";
import { useWorkspace } from "../state/workspace";

export type ContextKind = "selection" | "document" | "file" | "workspace" | "terminal" | "diagnostics";

export interface ContextItem {
  id: string;
  kind: ContextKind;
  /** Short chip label. */
  label: string;
  /** Exact text sent. */
  text: string;
  languageId?: string;
  path?: string;
  /** Where a selection or document came from, so answers can be applied
   *  back to it. */
  source?: { docId: string; from: number; to: number; docLength: number };
  /** For workspace context: what was left out and why. */
  note?: string;
}

let seq = 0;
const nextId = () => `ctx-${Date.now().toString(36)}-${++seq}`;

/** Path relative to the open folder, for labels and prompts. */
export function displayPath(path: string | null | undefined): string {
  if (!path) return "untitled";
  const root = useWorkspace.getState().root;
  if (root && (path.startsWith(root + "/") || path.startsWith(root + "\\"))) return path.slice(root.length + 1).replace(/\\/g, "/");
  return path;
}

/** The text editor the user last worked in. */
export function activeTextDocId(): string | null {
  const id = useDocs.getState().activeId;
  const doc = id ? getDoc(id) : undefined;
  return doc && doc.status === "ready" && registry.state(id!) ? id : null;
}

export function selectionContext(docId = activeTextDocId()): ContextItem | null {
  const doc = docId ? getDoc(docId) : undefined;
  const st = docId ? registry.state(docId) : null;
  if (!doc || !st) return null;
  const sel = st.selection.main;
  if (sel.empty) return null;
  const fromLine = st.doc.lineAt(sel.from).number;
  const toLine = st.doc.lineAt(sel.to).number;
  return {
    id: nextId(),
    kind: "selection",
    label: `${docTitle(doc)}:${fromLine === toLine ? fromLine : `${fromLine}-${toLine}`}`,
    text: st.sliceDoc(sel.from, sel.to),
    languageId: doc.languageId,
    path: displayPath(doc.path),
    source: { docId: doc.id, from: sel.from, to: sel.to, docLength: st.doc.length },
  };
}

export function documentContext(docId = activeTextDocId()): ContextItem | null {
  const doc = docId ? getDoc(docId) : undefined;
  const st = docId ? registry.state(docId) : null;
  if (!doc || !st) return null;
  return {
    id: nextId(),
    kind: "document",
    label: docTitle(doc),
    text: st.doc.toString(),
    languageId: doc.languageId,
    path: displayPath(doc.path),
    source: { docId: doc.id, from: 0, to: st.doc.length, docLength: st.doc.length },
  };
}

/** A file's text: the open buffer if there is one, else from disk. */
async function fileText(path: string, maxBytes: number): Promise<{ text: string; languageId?: string } | { error: string }> {
  const open = Object.values(useDocs.getState().docs).find((d) => d.path === path && registry.state(d.id));
  if (open) return { text: registry.state(open.id)!.doc.toString(), languageId: open.languageId };
  try {
    const doc = await ipc.readTextFile(path, undefined, maxBytes);
    return { text: doc.content };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

export async function fileContext(path: string): Promise<ContextItem | { error: string }> {
  const maxBytes = getSetting("ai.workspaceMaxKB") * 1024;
  const r = await fileText(path, maxBytes);
  if ("error" in r) return r;
  const rel = displayPath(path);
  return { id: nextId(), kind: "file", label: rel.split("/").pop() ?? rel, text: r.text, languageId: r.languageId, path: rel };
}

export interface WorkspacePlan {
  root: string;
  files: string[];
  total: number;
  truncated: boolean;
}

/** Which files workspace context would include (shown to the user first). */
export async function planWorkspace(): Promise<WorkspacePlan | null> {
  const root = useWorkspace.getState().root;
  if (!root) return null;
  const index = await ipc.listWorkspaceFiles(root, false);
  const maxFiles = getSetting("ai.workspaceMaxFiles");
  const files = index.files.filter((f) => !/(^|\/)(\.git|node_modules|target|dist|build)\//.test(f) && !/\.(lock|min\.js|map|png|jpe?g|gif|ico|pdf|zip|gz|woff2?|ttf|exe|dll|so|dylib|bin)$/i.test(f));
  return { root, files: files.slice(0, maxFiles), total: files.length, truncated: index.truncated || files.length > maxFiles };
}

/** Read the planned files up to the size limit into one context item. */
export async function workspaceContext(plan: WorkspacePlan): Promise<ContextItem> {
  const budget = getSetting("ai.workspaceMaxKB") * 1024;
  const sep = plan.root.includes("\\") ? "\\" : "/";
  let used = 0;
  const parts: string[] = [];
  const skipped: string[] = [];
  for (const rel of plan.files) {
    if (used >= budget) {
      skipped.push(rel);
      continue;
    }
    const r = await fileText(plan.root + sep + rel.split("/").join(sep), budget - used);
    if ("error" in r) {
      skipped.push(rel);
      continue;
    }
    used += r.text.length;
    parts.push(`### ${rel}\n\`\`\`\n${r.text}\n\`\`\``);
  }
  const notes: string[] = [];
  if (skipped.length) notes.push(`${skipped.length} file(s) left out (size limit, binary or unreadable)`);
  if (plan.truncated) notes.push(`only the first ${plan.files.length} of ${plan.total} files were considered`);
  return {
    id: nextId(),
    kind: "workspace",
    label: `Workspace (${parts.length} files)`,
    text: `Files from the workspace (paths relative to its root):\n\n${parts.join("\n\n")}`,
    note: notes.join("; ") || undefined,
  };
}

export function terminalItem(): ContextItem | null {
  const t = terminalContext(getSetting("ai.terminalLines"));
  if (!t || !t.text.trim()) return null;
  return { id: nextId(), kind: "terminal", label: t.selection ? "Terminal selection" : `Terminal (${t.name})`, text: t.text };
}

const SEVERITY = ["", "error", "warning", "info", "hint"];

/** Problems for one document (by path), or for every file. */
export function diagnosticsItem(path?: string | null): ContextItem | null {
  const entries = Object.values(useLsp.getState().problems).filter((e) => e.diagnostics.length && (!path || e.path === path));
  if (!entries.length) return null;
  const lines: string[] = [];
  for (const e of entries) {
    for (const d of e.diagnostics) {
      const where = `${displayPath(e.path ?? e.uri)}:${d.range.start.line + 1}:${d.range.start.character + 1}`;
      lines.push(`${where} ${SEVERITY[d.severity ?? 1] ?? "error"}${d.source ? ` [${d.source}]` : ""}: ${d.message}`);
    }
  }
  return {
    id: nextId(),
    kind: "diagnostics",
    label: path ? `Problems in ${displayPath(path).split("/").pop()}` : `All problems (${lines.length})`,
    text: lines.join("\n"),
  };
}

export function contextBytes(items: ContextItem[]): number {
  return items.reduce((n, c) => n + new TextEncoder().encode(c.text).length, 0);
}
