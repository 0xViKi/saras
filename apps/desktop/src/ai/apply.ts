/**
 * Applying AI answers to documents. Nothing changes without the user:
 * every edit opens a review (inline diff with per-change Accept and
 * Reject), and is applied as one undoable step only if the document did
 * not change meanwhile. Applied edits can be reverted from the chat.
 */
import { create } from "zustand";
import { docTitle, getDoc, isEditable, newUntitled } from "../documents";
import { editsBetween } from "../lib/textEdits";
import { registry } from "../state/docRegistry";
import { toast } from "../state/ui";
import { activeTextDocId, type ContextItem } from "./context";
import { recordApplied, useChat, type AiMessage } from "./chat";
import type { CodeBlock } from "./prompt";

export interface ReviewRequest {
  title: string;
  detail: string;
  original: string;
  proposed: string;
  languageId: string;
  resolve: (text: string | null) => void;
}

export const useAiReview = create<{ request: ReviewRequest | null }>(() => ({ request: null }));

function review(req: Omit<ReviewRequest, "resolve">): Promise<string | null> {
  return new Promise((resolve) => {
    useAiReview.getState().request?.resolve(null);
    useAiReview.setState({
      request: {
        ...req,
        resolve: (text) => {
          useAiReview.setState({ request: null });
          resolve(text);
        },
      },
    });
  });
}

/** The selection or document the question was about. */
function sourceOf(convId: string, msg: AiMessage): ContextItem | null {
  const conv = useChat.getState().conversations.find((c) => c.id === convId);
  if (!conv) return null;
  const i = conv.messages.findIndex((m) => m.id === msg.id);
  for (let j = i - 1; j >= 0; j--) {
    const m = conv.messages[j]!;
    if (m.role !== "user") continue;
    return m.context.find((c) => c.kind === "selection" && c.source) ?? m.context.find((c) => c.kind === "document" && c.source) ?? null;
  }
  return null;
}

interface Target {
  docId: string;
  from: number;
  to: number;
  what: string;
}

/** Where an answer applies: the attached selection or document if it is
 *  still there, else the active editor's selection (or whole text). */
function resolveTarget(source: ContextItem | null): Target | null {
  if (source?.source) {
    const { docId, from, to } = source.source;
    const st = registry.state(docId);
    const doc = getDoc(docId);
    if (st && doc) {
      if (st.sliceDoc(from, Math.min(to, st.doc.length)) === source.text && to <= st.doc.length) {
        return { docId, from, to, what: source.kind === "selection" ? `the selection in ${docTitle(doc)}` : docTitle(doc) };
      }
      // The document changed: find the original text again.
      const text = st.doc.toString();
      const at = source.text ? text.indexOf(source.text) : -1;
      if (at >= 0 && text.indexOf(source.text, at + 1) < 0) {
        return { docId, from: at, to: at + source.text.length, what: `the original text in ${docTitle(doc)}` };
      }
      if (source.kind === "document") return { docId, from: 0, to: st.doc.length, what: docTitle(doc) };
    }
  }
  const id = activeTextDocId();
  const st = id ? registry.state(id) : null;
  const doc = id ? getDoc(id) : undefined;
  if (!id || !st || !doc) return null;
  const sel = st.selection.main;
  return sel.empty ? { docId: id, from: 0, to: st.doc.length, what: docTitle(doc) } : { docId: id, from: sel.from, to: sel.to, what: `the selection in ${docTitle(doc)}` };
}

export async function applyBlock(convId: string, msg: AiMessage, index: number, block: CodeBlock): Promise<void> {
  const target = resolveTarget(sourceOf(convId, msg));
  if (!target) {
    toast("info", "No editor to apply to", "Open a file, or select the text to replace, then try again.");
    return;
  }
  const doc = getDoc(target.docId)!;
  if (!isEditable(doc)) {
    toast("warning", `${docTitle(doc)} is read-only`);
    return;
  }
  const st = registry.state(target.docId)!;
  const before = st.doc.toString();
  const proposed = before.slice(0, target.from) + block.code + before.slice(target.to);
  if (proposed === before) {
    toast("info", "Nothing to change", "The code is the same as the text it would replace.");
    return;
  }
  const reviewed = await review({
    title: `Review changes to ${docTitle(doc)}`,
    detail: `Replaces ${target.what}. Accept or reject each change, edit if needed, then apply.`,
    original: before,
    proposed,
    languageId: doc.languageId,
  });
  if (reviewed === null) return;
  const now = registry.state(target.docId);
  if (!now || now.doc.toString() !== before) {
    toast("warning", "Not applied", `${docTitle(doc)} changed while you were reviewing. Apply again to review the new text.`);
    return;
  }
  const edits = editsBetween(before, reviewed);
  if (!edits.length) return;
  registry.dispatch(target.docId, { changes: edits, userEvent: "input.ai", scrollIntoView: true });
  recordApplied(convId, msg.id, index, { docId: target.docId, before, after: reviewed, reverted: false });
  toast("success", `Applied to ${docTitle(doc)}`, "Unsaved. Undo or Revert in the chat takes it back.");
}

export function revertApplied(convId: string, msg: AiMessage, index: number): void {
  const edit = msg.applied?.[index];
  if (!edit || edit.reverted) return;
  const st = registry.state(edit.docId);
  const doc = getDoc(edit.docId);
  if (!st || !doc) {
    toast("info", "Cannot revert", "The document is no longer open.");
    return;
  }
  if (st.doc.toString() !== edit.after) {
    toast("warning", "Cannot revert", `${docTitle(doc)} changed after the edit was applied. Use Undo in the editor instead.`);
    return;
  }
  registry.dispatch(edit.docId, { changes: editsBetween(edit.after, edit.before), userEvent: "input.ai" });
  recordApplied(convId, msg.id, index, { ...edit, reverted: true });
  toast("success", `Reverted ${docTitle(doc)}`);
}

/** Insert at the cursor of the active editor (replacing a selection). */
export function insertAtCursor(code: string): void {
  const id = activeTextDocId();
  const st = id ? registry.state(id) : null;
  const doc = id ? getDoc(id) : undefined;
  if (!id || !st || !doc) {
    toast("info", "No editor to insert into", "Open a file first.");
    return;
  }
  if (!isEditable(doc)) {
    toast("warning", `${docTitle(doc)} is read-only`);
    return;
  }
  const sel = st.selection.main;
  registry.dispatch(id, { changes: { from: sel.from, to: sel.to, insert: code }, selection: { anchor: sel.from + code.length }, userEvent: "input.ai", scrollIntoView: true });
}

const LANG_BY_FENCE: Record<string, string> = {
  js: "JavaScript",
  javascript: "JavaScript",
  ts: "TypeScript",
  typescript: "TypeScript",
  tsx: "TSX",
  jsx: "JSX",
  py: "Python",
  python: "Python",
  rs: "Rust",
  rust: "Rust",
  go: "Go",
  java: "Java",
  c: "C",
  cpp: "C++",
  "c++": "C++",
  cs: "C#",
  csharp: "C#",
  sh: "Shell",
  bash: "Shell",
  shell: "Shell",
  json: "JSON",
  yaml: "YAML",
  yml: "YAML",
  html: "HTML",
  css: "CSS",
  sql: "SQL",
  md: "Markdown",
  markdown: "Markdown",
  mermaid: "Mermaid",
  toml: "TOML",
  xml: "XML",
};

export function languageForFence(lang: string): string | undefined {
  return LANG_BY_FENCE[lang.toLowerCase()];
}

export function openInNewFile(block: CodeBlock): void {
  newUntitled({ content: block.code, languageId: languageForFence(block.lang) });
}
