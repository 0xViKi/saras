/**
 * Reacting to edits and to changes on disk: dirty tracking, crash-recovery
 * snapshots, auto save, and detection of external modifications.
 */
import { ipc } from "../ipc/client";
import { isKind } from "../ipc/errors";
import { debounce, type Debounced } from "../lib/timing";
import { registry } from "../state/docRegistry";
import { getSetting } from "../settings/store";
import { formatChanged, getDoc, updateDoc, useDocs, type DocMeta } from "./store";
import { reloadDoc } from "./lifecycle";
import { saveDoc } from "./save";

const DIRTY_CHECK_MS = 250;
const RECOVERY_MS = 1000;

interface Timers {
  dirty: Debounced<[]>;
  recovery: Debounced<[]>;
}
const timers = new Map<string, Timers>();
const autosaveTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** Restart the auto-save countdown. The delay is read each time, so a
 *  settings change applies to the next edit. */
function scheduleAutosave(id: string): void {
  const prev = autosaveTimers.get(id);
  if (prev) clearTimeout(prev);
  autosaveTimers.set(
    id,
    setTimeout(() => {
      autosaveTimers.delete(id);
      const doc = getDoc(id);
      if (doc?.dirty && doc.path && !doc.conflict && getSetting("files.autoSave") === "afterDelay") {
        void saveDoc(id, { quiet: true });
      }
    }, getSetting("files.autoSaveDelay")),
  );
}

function timersFor(id: string): Timers {
  let t = timers.get(id);
  if (!t) {
    t = {
      dirty: debounce(() => recomputeDirty(id), DIRTY_CHECK_MS),
      recovery: debounce(() => void persistRecovery(id), RECOVERY_MS),
    };
    timers.set(id, t);
  }
  return t;
}

/** Called by the editor on every text change. Cheap: marks the document
 *  dirty at once and defers the exact comparison and persistence. */
export function onBufferChanged(id: string): void {
  const doc = getDoc(id);
  if (!doc) return;
  if (!doc.dirty) updateDoc(id, { dirty: true });
  const t = timersFor(id);
  t.dirty();
  t.recovery();
  if (getSetting("files.autoSave") === "afterDelay") scheduleAutosave(id);
}

/** Exact dirty state: text differs from disk, or the save format changed.
 *  Undoing back to the saved text makes a document clean again. */
export function recomputeDirty(id: string): boolean {
  const doc = getDoc(id);
  if (!doc) return false;
  const dirty = registry.isModified(id) || (doc.path !== null && formatChanged(doc));
  if (dirty !== doc.dirty) {
    updateDoc(id, { dirty });
    if (!dirty) void ipc.deleteRecovery(id).catch(() => {});
  }
  return dirty;
}

export function recoveryMeta(doc: DocMeta): Record<string, unknown> {
  return {
    languageId: doc.languageId,
    encoding: doc.encoding,
    hasBom: doc.hasBom,
    lineEnding: doc.lineEnding,
    stamp: doc.stamp,
    untitledIndex: doc.untitledIndex,
  };
}

/** Snapshot an unsaved buffer so it survives a crash. */
export async function persistRecovery(id: string): Promise<void> {
  const doc = getDoc(id);
  const text = registry.text(id);
  if (!doc || text === undefined) return;
  try {
    if (doc.dirty) {
      await ipc.putRecovery({ docId: id, path: doc.path ?? undefined, content: text, meta: recoveryMeta(doc), updatedAt: 0 });
    } else {
      await ipc.deleteRecovery(id);
    }
  } catch (err) {
    console.error("Failed to write recovery data", err);
  }
}

/** Write recovery data for every dirty document now (before quitting). */
export async function flushAllRecovery(): Promise<void> {
  for (const t of timers.values()) t.recovery.cancel();
  await Promise.all(Object.keys(useDocs.getState().docs).map((id) => persistRecovery(id)));
}

export function dropDocTimers(id: string): void {
  const t = timers.get(id);
  t?.dirty.cancel();
  t?.recovery.cancel();
  timers.delete(id);
  const a = autosaveTimers.get(id);
  if (a) clearTimeout(a);
  autosaveTimers.delete(id);
}

const checking = new Set<string>();

/**
 * Compare open documents with the disk. A clean document whose file changed
 * is reloaded silently; a dirty one is flagged as a conflict so the user can
 * choose. Nothing is overwritten without the user's decision.
 */
export async function checkDocsOnDisk(ids?: string[]): Promise<void> {
  const docs = useDocs.getState().docs;
  const targets = (ids ?? Object.keys(docs)).filter((id) => docs[id]?.path && docs[id]?.status === "ready");
  await Promise.all(
    targets.map(async (id) => {
      if (checking.has(id)) return;
      checking.add(id);
      try {
        const doc = getDoc(id);
        if (!doc?.path || doc.saving) return;
        let stamp;
        try {
          stamp = await ipc.statFile(doc.path);
        } catch (err) {
          if (!isKind(err, "accessNotGranted")) console.warn("stat failed", doc.path, err);
          return;
        }
        const now = getDoc(id);
        if (!now || now.saving) return;
        if (stamp === null) {
          if (now.stamp !== null && now.conflict !== "deleted") {
            updateDoc(id, { conflict: "deleted", dirty: true });
            void persistRecovery(id);
          }
          return;
        }
        if (now.stamp && stamp.modifiedMs === now.stamp.modifiedMs && stamp.size === now.stamp.size) {
          if (now.conflict === "deleted") updateDoc(id, { conflict: null });
          return;
        }
        if (now.dirty) {
          if (now.conflict !== "modified") updateDoc(id, { conflict: "modified" });
        } else {
          await reloadDoc(id, { quiet: true });
        }
      } finally {
        checking.delete(id);
      }
    }),
  );
}

/** Handle a batch of changed paths from the workspace watcher. */
export function handleDiskChanges(paths: string[], rescan: boolean): void {
  const norm = (p: string) => p.replace(/\\/g, "/");
  const changed = new Set(paths.map(norm));
  const ids = Object.values(useDocs.getState().docs)
    .filter((d) => d.path && (rescan || changed.has(norm(d.path))))
    .map((d) => d.id);
  if (ids.length) void checkDocsOnDisk(ids);
}
