import { create } from "zustand";
import type { FileStamp, LineEnding, TextEncoding } from "@saras/shared-types";
import { basename } from "../lib/paths";
import { groupIds, leaf, type LayoutNode } from "./layoutTree";

/** "viewer": shown by a native-backed viewer (large-file mode, hex) with
 *  no text buffer. */
export type DocStatus = "loading" | "ready" | "error" | "viewer";

export type ViewerKind = "large" | "hex" | "diff" | "tool";

/** Developer tools shown as editor tabs. */
export type ToolId = "codec" | "hash" | "json" | "regex" | "color" | "uuid" | "timestamp" | "snippets" | "markdown" | "mermaid";

export const TOOL_TITLES: Record<ToolId, string> = {
  codec: "Encode / Decode",
  hash: "Hash",
  json: "JSON Viewer",
  regex: "Regex Tester",
  color: "Colour",
  uuid: "UUID Generator",
  timestamp: "Timestamp Converter",
  snippets: "Snippets",
  markdown: "Markdown Preview",
  mermaid: "Diagram Preview",
};

export interface ToolRef {
  id: ToolId;
  /** Document the tool works on (Markdown and diagram previews). */
  source: string | null;
  /** Title override (e.g. "Preview README.md"). */
  title: string | null;
}

/** One side of a comparison. */
export type DiffSide =
  /** A file in a Git repository: at a commit ("HEAD" or an id) or, with
   *  `rev` null, in the index. `path` is repository-relative. */
  | { kind: "git"; root: string; rev: string | null; path: string; label: string }
  /** A file on disk, or its open (possibly unsaved) buffer. */
  | { kind: "file"; path: string; label: string }
  /** A file as saved on disk, ignoring unsaved edits. */
  | { kind: "disk"; path: string; label: string }
  /** Nothing (an added or deleted file). */
  | { kind: "empty"; label: string };

export interface DiffSpec {
  title: string;
  left: DiffSide;
  right: DiffSide;
  /** Language for highlighting, from the file name. */
  languageId: string;
}

/** Metadata for one open document. The text itself lives in the buffer
 *  registry (see `state/docRegistry.ts`), not here. */
export interface DocMeta {
  id: string;
  /** Absolute path, or null for an untitled buffer. */
  path: string | null;
  untitledIndex: number | null;
  languageId: string;
  encoding: TextEncoding;
  hasBom: boolean;
  lineEnding: LineEnding;
  mixedLineEndings: boolean;
  /** Decoding replaced invalid bytes; saving would not round-trip. */
  lossy: boolean;
  /** The file is not writable on disk. */
  diskReadOnly: boolean;
  /** The user chose to edit despite `lossy` or `diskReadOnly`. */
  allowEdit: boolean;
  /** Disk fingerprint when last loaded or saved; null if never on disk. */
  stamp: FileStamp | null;
  /** Encoding, BOM and line ending as last loaded or saved. */
  savedFormat: { encoding: TextEncoding; hasBom: boolean; lineEnding: LineEnding };
  dirty: boolean;
  pinned: boolean;
  status: DocStatus;
  error: { kind: string; message: string } | null;
  /** The file changed or vanished on disk while open with edits. */
  conflict: "modified" | "deleted" | null;
  saving: boolean;
  /** Which viewer shows a document whose status is "viewer". */
  viewer: ViewerKind | null;
  /** What a "diff" viewer compares. */
  diff: DiffSpec | null;
  /** The tool a "tool" viewer shows. */
  tool: ToolRef | null;
}

export interface ClosedDoc {
  path: string;
}

/** One editor group: an ordered set of tabs with one active tab. A document
 *  can have tabs in several groups; it closes when its last tab closes. */
export interface EditorGroup {
  id: string;
  tabs: string[];
  activeId: string | null;
}

export const FIRST_GROUP = "g1";

export interface DocsState {
  docs: Record<string, DocMeta>;
  groups: Record<string, EditorGroup>;
  layout: LayoutNode;
  /** The group with keyboard focus; new tabs open here. */
  activeGroupId: string;
  /** Derived: the active tab of the active group. */
  activeId: string | null;
  /** Recently closed files, most recent last. */
  closed: ClosedDoc[];
}

export const useDocs = create<DocsState>(() => ({
  docs: {},
  groups: { [FIRST_GROUP]: { id: FIRST_GROUP, tabs: [], activeId: null } },
  layout: leaf(FIRST_GROUP),
  activeGroupId: FIRST_GROUP,
  activeId: null,
  closed: [],
}));

/** Recompute derived fields after changing groups. */
export function derive<T extends Pick<DocsState, "groups" | "activeGroupId">>(s: T): T & { activeId: string | null } {
  return { ...s, activeId: s.groups[s.activeGroupId]?.activeId ?? null };
}

export function activeGroup(): EditorGroup {
  const s = useDocs.getState();
  return s.groups[s.activeGroupId]!;
}

/** Groups that have a tab for `docId`, in layout order. */
export function groupsOf(docId: string): string[] {
  const s = useDocs.getState();
  return groupIds(s.layout).filter((g) => s.groups[g]?.tabs.includes(docId));
}

/** All open document ids in layout order (each once). */
export function allDocIds(): string[] {
  const s = useDocs.getState();
  const out = new Set<string>();
  for (const g of groupIds(s.layout)) for (const id of s.groups[g]?.tabs ?? []) out.add(id);
  return [...out];
}

export function getDoc(id: string): DocMeta | undefined {
  return useDocs.getState().docs[id];
}

export function updateDoc(id: string, patch: Partial<DocMeta>): void {
  useDocs.setState((s) => {
    const doc = s.docs[id];
    if (!doc) return s;
    return { docs: { ...s.docs, [id]: { ...doc, ...patch } } };
  });
}

export function docTitle(doc: Pick<DocMeta, "path" | "untitledIndex"> & { diff?: DiffSpec | null; tool?: ToolRef | null }): string {
  if (doc.diff) return doc.diff.title;
  if (doc.tool) return doc.tool.title ?? TOOL_TITLES[doc.tool.id];
  return doc.path ? basename(doc.path) : `Untitled-${doc.untitledIndex ?? 1}`;
}

export function findDocByPath(path: string): DocMeta | undefined {
  const norm = (p: string) => p.replace(/\\/g, "/");
  const target = norm(path);
  return Object.values(useDocs.getState().docs).find((d) => d.path !== null && norm(d.path) === target);
}

export function isEditable(doc: DocMeta): boolean {
  return doc.status === "ready" && (doc.allowEdit || (!doc.lossy && !doc.diskReadOnly));
}

export function formatChanged(doc: DocMeta): boolean {
  const f = doc.savedFormat;
  return f.encoding !== doc.encoding || f.hasBom !== doc.hasBom || f.lineEnding !== doc.lineEnding;
}
