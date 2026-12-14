/**
 * Saving documents. Every save goes through the native atomic writer with
 * the document's last known disk stamp, so a file changed by another
 * program is never overwritten without the user's explicit choice.
 */
import { viewerHooks } from "./viewers";
import type { ChangeSpec, Text } from "@saras/editor";
import type { FileStamp, WriteRequest } from "@saras/shared-types";
import { ipc } from "../ipc/client";
import { AppError } from "../ipc/errors";
import { dirname } from "../lib/paths";
import { registry } from "../state/docRegistry";
import { ask, reportError, toast } from "../state/ui";
import { getSetting } from "../settings/store";
import { applyLanguage } from "./buffers";
import { languageForPath } from "./lifecycle";
import { allDocIds, docTitle, getDoc, updateDoc, useDocs } from "./store";

export interface SaveOptions {
  /** Always ask for a new path. */
  saveAs?: boolean;
  /** Auto save: no dialogs; failures are reported but not prompted. */
  quiet?: boolean;
}

/** Set by the formatting service (kept out of this module to avoid a
 *  dependency cycle). Runs before a non-quiet save. */
export const saveHooks: { beforeSave?: (id: string, opts: SaveOptions) => Promise<void> } = {};

/** Changes applied on save according to settings (undoable). */
function saveTransforms(id: string): void {
  const state = registry.state(id);
  if (!state) return;
  const changes: ChangeSpec[] = [];
  if (getSetting("files.trimTrailingWhitespace")) {
    for (let n = 1; n <= state.doc.lines; n++) {
      const line = state.doc.line(n);
      const m = /[ \t]+$/.exec(line.text);
      if (m) changes.push({ from: line.from + m.index, to: line.to });
    }
  }
  if (getSetting("files.insertFinalNewline") && state.doc.length > 0 && !state.doc.sliceString(state.doc.length - 1).endsWith("\n")) {
    changes.push({ from: state.doc.length, insert: "\n" });
  }
  if (changes.length) registry.dispatch(id, { changes, userEvent: "save.format" });
}

/** Save one document. Resolves to true if it was written. */
export async function saveDoc(id: string, opts: SaveOptions = {}): Promise<boolean> {
  const doc = getDoc(id);
  if (doc?.status === "viewer" && doc.viewer === "large" && !doc.saving) return (await viewerHooks.save?.(id, opts)) ?? false;
  if (!doc || doc.status !== "ready" || doc.saving) return false;

  let path = doc.path;
  let expectStamp = doc.stamp;
  if (!path || opts.saveAs) {
    if (opts.quiet) return false;
    try {
      const chosen = await ipc.saveAsDialog(docTitle(doc), doc.path ? dirname(doc.path) : undefined);
      if (!chosen) return false;
      // A different target has no "expected" content.
      if (chosen !== doc.path) expectStamp = null;
      path = chosen;
    } catch (err) {
      reportError("Could not open the Save dialog", err);
      return false;
    }
  }

  if (saveHooks.beforeSave) {
    try {
      await saveHooks.beforeSave(id, opts);
    } catch (err) {
      console.warn("[save] format on save failed", err);
    }
    if (getDoc(id)?.saving) return false;
  }
  saveTransforms(id);
  const state = registry.state(id);
  if (!state) return false;
  const snapshot = state.doc;
  updateDoc(id, { saving: true });

  let request: WriteRequest = {
    content: snapshot.toString(),
    encoding: doc.encoding,
    hasBom: doc.hasBom,
    lineEnding: doc.lineEnding,
    expected: expectStamp ?? undefined,
    overwrite: false,
  };

  try {
    for (;;) {
      try {
        const stamp = await ipc.writeTextFile(path, request);
        finishSave(id, path, stamp, snapshot, request);
        return true;
      } catch (err) {
        const e = AppError.from(err);
        const retry = opts.quiet ? null : await resolveSaveError(id, path, e, request);
        if (!retry) {
          if (e.kind === "conflict") updateDoc(id, { conflict: "modified" });
          if (opts.quiet) toast("warning", `Auto save skipped for ${docTitle(doc)}`, e.message);
          else if (!["conflict", "unencodable", "accessNotGranted", "permissionDenied"].includes(e.kind)) {
            reportError(`Could not save ${docTitle(doc)}`, e);
          }
          return false;
        }
        request = retry;
      }
    }
  } finally {
    updateDoc(id, { saving: false });
  }
}

/** Ask the user how to proceed after a failed write. Returns the request to
 *  retry with, or null to give up. */
async function resolveSaveError(id: string, path: string, e: AppError, request: WriteRequest): Promise<WriteRequest | null> {
  const doc = getDoc(id);
  if (!doc) return null;
  if (e.kind === "conflict") {
    const choice = await ask({
      title: "File changed on disk",
      message: `${docTitle(doc)} was changed by another program after you opened it.`,
      detail: "Overwriting replaces the version on disk with yours. To keep the other version, cancel and use Reload.",
      buttons: [
        { value: "overwrite", label: "Overwrite", variant: "danger" },
        { value: "cancel", label: "Cancel", variant: "ghost" },
      ],
      cancelValue: "cancel",
    });
    return choice === "overwrite" ? { ...request, overwrite: true } : null;
  }
  if (e.kind === "unencodable") {
    const choice = await ask({
      title: "Characters cannot be saved",
      message: `The document contains characters that cannot be represented in its current encoding.`,
      detail: "Save it as UTF-8 instead, or cancel and remove those characters.",
      buttons: [
        { value: "utf8", label: "Save as UTF-8", variant: "primary" },
        { value: "cancel", label: "Cancel", variant: "ghost" },
      ],
      cancelValue: "cancel",
    });
    if (choice !== "utf8") return null;
    updateDoc(id, { encoding: "utf8", hasBom: false });
    return { ...request, encoding: "utf8", hasBom: false };
  }
  if (e.kind === "accessNotGranted" || e.kind === "permissionDenied") {
    const choice = await ask({
      title: "Cannot write file",
      message: `Saras cannot write to ${path}.`,
      detail: e.message,
      buttons: [
        { value: "saveAs", label: "Save As…", variant: "primary" },
        { value: "cancel", label: "Cancel", variant: "ghost" },
      ],
      cancelValue: "cancel",
    });
    // Run after this save attempt has released the "saving" flag.
    if (choice === "saveAs") setTimeout(() => void saveDoc(id, { saveAs: true }), 0);
    return null;
  }
  return null;
}

function finishSave(id: string, path: string, stamp: FileStamp, snapshot: Text, request: WriteRequest): void {
  const doc = getDoc(id);
  if (!doc) return;
  registry.setSavedText(id, snapshot);
  const pathChanged = doc.path !== path;
  const languageId = pathChanged ? languageForPath(path) : doc.languageId;
  const stillModified = !registry.state(id)?.doc.eq(snapshot);
  useDocs.setState((s) => ({
    docs: {
      ...s.docs,
      [id]: {
        ...doc,
        path,
        untitledIndex: null,
        languageId,
        stamp,
        encoding: request.encoding,
        hasBom: request.hasBom,
        lineEnding: request.lineEnding,
        savedFormat: { encoding: request.encoding, hasBom: request.hasBom, lineEnding: request.lineEnding },
        mixedLineEndings: false,
        lossy: false,
        conflict: null,
        dirty: stillModified,
      },
    },
  }));
  if (pathChanged) void applyLanguage(id, languageId);
  if (!stillModified) void ipc.deleteRecovery(id).catch(() => {});
}

/** Save every modified document. Untitled ones prompt for a path. */
export async function saveAll(): Promise<void> {
  const { docs } = useDocs.getState();
  for (const id of allDocIds()) {
    if (docs[id]?.dirty) {
      const ok = await saveDoc(id);
      if (!ok && !docs[id]?.path) return; // user cancelled a Save As
    }
  }
}
