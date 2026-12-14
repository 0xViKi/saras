import { detectLanguage, PLAIN_TEXT_ID, snippet, type EditorView } from "@saras/editor";
import type { Command } from "../commands/registry";
import { docTitle, getDoc, groupIds, openDiff, openTool, splitEditor, useDocs, type ToolId } from "../documents";
import { ipc } from "../ipc/client";
import { basename } from "../lib/paths";
import { openOverlay, toast } from "../state/ui";

const TOOLS: { id: ToolId; title: string }[] = [
  { id: "codec", title: "Encode / Decode (Base64, URL, Hex, HTML, JSON, ROT13)" },
  { id: "hash", title: "Hash Text or File (MD5, SHA-1, SHA-2)" },
  { id: "json", title: "JSON Viewer" },
  { id: "regex", title: "Regex Tester" },
  { id: "color", title: "Colour Picker and Converter" },
  { id: "uuid", title: "UUID Generator" },
  { id: "timestamp", title: "Timestamp Converter" },
];

const activeText = () => {
  const id = useDocs.getState().activeId;
  const d = id ? getDoc(id) : undefined;
  return d?.status === "ready" ? d : undefined;
};

function openMarkdownPreview(side: boolean): void {
  const doc = activeText();
  if (!doc) return;
  if (doc.languageId !== "Markdown") {
    toast("info", "Markdown preview is for Markdown files", `${docTitle(doc)} is ${doc.languageId}.`);
    return;
  }
  let groupId: string | undefined;
  if (side) {
    const s = useDocs.getState();
    const ids = groupIds(s.layout);
    groupId = ids[ids.indexOf(s.activeGroupId) + 1] ?? splitEditor("right", s.activeGroupId, null);
  }
  openTool("markdown", { source: doc.id, title: `Preview ${docTitle(doc)}`, groupId });
}

async function compareWith(): Promise<void> {
  const doc = activeText();
  if (!doc?.path) {
    toast("info", "Save the file first", "Comparison works on files.");
    return;
  }
  const picked = (await ipc.openFileDialog().catch(() => []))[0];
  if (!picked) return;
  openDiff({
    title: `${basename(doc.path)} ↔ ${basename(picked)}`,
    left: { kind: "file", path: doc.path, label: doc.path },
    right: { kind: "file", path: picked, label: picked },
    languageId: doc.languageId,
  });
}

async function compareTwo(): Promise<void> {
  let paths = await ipc.openFileDialog().catch(() => [] as string[]);
  if (paths.length === 1) {
    toast("info", "Choose the second file");
    const more = await ipc.openFileDialog().catch(() => [] as string[]);
    paths = [...paths, ...more];
  }
  if (paths.length < 2) return;
  const [a, b] = paths as [string, string];
  openDiff({ title: `${basename(a)} ↔ ${basename(b)}`, left: { kind: "file", path: a, label: a }, right: { kind: "file", path: b, label: b }, languageId: detectLanguage(a)?.name ?? PLAIN_TEXT_ID });
}

function compareWithSaved(): void {
  const doc = activeText();
  if (!doc?.path) {
    toast("info", "The document has never been saved");
    return;
  }
  openDiff({
    title: `${basename(doc.path)} (Saved ↔ Editor)`,
    left: { kind: "disk", path: doc.path, label: "On disk" },
    right: { kind: "file", path: doc.path, label: "In the editor" },
    languageId: doc.languageId,
  });
}

/** Insert a snippet chosen from a list into the active editor. */
export function insertSnippetInto(view: EditorView, template: string): void {
  const sel = view.state.selection.main;
  snippet(template)(view, null, sel.from, sel.to);
  view.focus();
}

export function toolCommands(): Command[] {
  return [
    ...TOOLS.map((t) => ({ id: `tools.${t.id}`, title: t.title, category: "Tools", run: () => void openTool(t.id) })),
    { id: "snippets.manage", title: "Manage Snippets", category: "Snippets", run: () => void openTool("snippets") },
    {
      id: "snippets.insert",
      title: "Insert Snippet…",
      category: "Snippets",
      enabled: () => !!activeText(),
      run: () => openOverlay("snippets"),
    },
    { id: "markdown.preview", title: "Open Preview", category: "Markdown", enabled: () => activeText()?.languageId === "Markdown", run: () => openMarkdownPreview(false) },
    { id: "markdown.previewToSide", title: "Open Preview to the Side", category: "Markdown", enabled: () => activeText()?.languageId === "Markdown", run: () => openMarkdownPreview(true) },
    { id: "compare.withFile", title: "Compare Active File With…", category: "File", enabled: () => !!activeText()?.path, run: compareWith },
    { id: "compare.withSaved", title: "Compare Active File with Saved", category: "File", enabled: () => !!activeText()?.path, run: compareWithSaved },
    { id: "compare.twoFiles", title: "Compare Two Files…", category: "File", run: compareTwo },
  ];
}
