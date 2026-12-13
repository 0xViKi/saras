import { create } from "zustand";
import type { FileStamp, LineEnding, TextEncoding } from "@saras/shared-types";
import { basename } from "../lib/paths";

export type DocStatus = "loading" | "ready" | "error";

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
}

export interface ClosedDoc {
  path: string;
}

export interface DocsState {
  docs: Record<string, DocMeta>;
  /** Tab order. */
  order: string[];
  activeId: string | null;
  /** Recently closed files, most recent last. */
  closed: ClosedDoc[];
}

export const useDocs = create<DocsState>(() => ({ docs: {}, order: [], activeId: null, closed: [] }));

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

export function docTitle(doc: Pick<DocMeta, "path" | "untitledIndex">): string {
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
