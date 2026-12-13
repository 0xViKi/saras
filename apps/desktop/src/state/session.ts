/**
 * Session persistence and restoration: which folder and tabs were open,
 * where the cursor was, and the layout. Unsaved text is not stored here but
 * in the recovery table (see documents/changes.ts).
 */
import type { Bootstrap, RecoveryEntry } from "@saras/shared-types";
import { PLAIN_TEXT_ID } from "@saras/editor";
import { ipc } from "../ipc/client";
import { debounce } from "../lib/timing";
import { getSetting } from "../settings/store";
import { registry } from "./docRegistry";
import { restoreLayout, useLayout } from "./layout";
import { expandedList, openRecentFolder, useWorkspace } from "./workspace";
import { activateDoc, newUntitled, openFile, togglePin, useDocs } from "../documents";
import { toast } from "./ui";

const SESSION_VERSION = 1;

interface SessionDoc {
  id: string;
  path: string | null;
  untitledIndex: number | null;
  languageId: string;
  pinned: boolean;
  selection: { anchor: number; head: number } | null;
  scrollTop: number;
}

interface Session {
  version: number;
  workspace: { root: string; expanded: string[] } | null;
  docs: SessionDoc[];
  activeId: string | null;
  layout: unknown;
}

export function snapshotSession(): Session {
  const { docs, order, activeId } = useDocs.getState();
  const ws = useWorkspace.getState();
  const layout = useLayout.getState();
  return {
    version: SESSION_VERSION,
    workspace: ws.root ? { root: ws.root, expanded: expandedList() } : null,
    docs: order
      .map((id) => docs[id])
      .filter((d) => d !== undefined)
      .filter((d) => d.path !== null || d.dirty)
      .map((d) => {
        const sel = registry.state(d.id)?.selection.main;
        return {
          id: d.id,
          path: d.path,
          untitledIndex: d.untitledIndex,
          languageId: d.languageId,
          pinned: d.pinned,
          selection: sel ? { anchor: sel.anchor, head: sel.head } : null,
          scrollTop: registry.scrollTop(d.id),
        };
      }),
    activeId,
    layout: { sidebarVisible: layout.sidebarVisible, sidebarWidth: layout.sidebarWidth, zoom: layout.zoom },
  };
}

export async function saveSessionNow(): Promise<void> {
  saveSessionSoon.cancel();
  try {
    await ipc.saveSession(snapshotSession());
  } catch (err) {
    console.error("Failed to save session", err);
  }
}

export const saveSessionSoon = debounce(() => void saveSessionNow(), 800);

/** Persist the session whenever tabs, the folder or the layout change. */
export function watchSession(): () => void {
  const unsubs = [
    useDocs.subscribe((s, prev) => {
      if (s.order !== prev.order || s.activeId !== prev.activeId || s.docs !== prev.docs) saveSessionSoon();
    }),
    useWorkspace.subscribe((s, prev) => {
      if (s.root !== prev.root || s.expanded !== prev.expanded) saveSessionSoon();
    }),
    useLayout.subscribe(() => saveSessionSoon()),
  ];
  return () => unsubs.forEach((u) => u());
}

function parseSession(raw: unknown): Session | null {
  if (typeof raw !== "object" || raw === null) return null;
  const s = raw as Partial<Session>;
  if (s.version !== SESSION_VERSION || !Array.isArray(s.docs)) return null;
  return s as Session;
}

/**
 * Restore the previous session. Documents with recovery data come back with
 * their unsaved text; recovery entries without a matching tab (e.g. after a
 * crash before the session was written) are restored as extra tabs.
 */
export async function restoreSession(boot: Bootstrap): Promise<void> {
  const session = parseSession(boot.session);
  const recovery = new Map<string, RecoveryEntry>(boot.recovery.map((r) => [r.docId, r]));
  if (session) restoreLayout(session.layout);

  const restoreTabs = getSetting("files.restoreSession");
  if (restoreTabs && session?.workspace) {
    await openRecentFolder(session.workspace.root, session.workspace.expanded);
  }

  const opened: Promise<unknown>[] = [];
  if (restoreTabs && session) {
    for (const d of session.docs) {
      const rec = recovery.get(d.id);
      recovery.delete(d.id);
      const restore = {
        id: d.id,
        selection: d.selection ?? undefined,
        scrollTop: d.scrollTop,
        pinned: false,
        languageId: d.languageId,
      };
      if (d.path) {
        opened.push(openFile(d.path, { activate: false, restore, recovered: rec?.content }).then(() => d.pinned && togglePin(d.id)));
      } else if (rec) {
        newUntitled({ id: d.id, content: rec.content, untitledIndex: d.untitledIndex ?? undefined, languageId: d.languageId });
      }
    }
  }

  // Unsaved work is restored even when session restore is off: losing it
  // silently is never acceptable.
  let orphaned = 0;
  for (const rec of recovery.values()) {
    orphaned++;
    const meta = rec.meta as { languageId?: string; untitledIndex?: number | null };
    if (rec.path) {
      opened.push(openFile(rec.path, { activate: false, restore: { id: rec.docId }, recovered: rec.content }));
    } else {
      newUntitled({
        id: rec.docId,
        content: rec.content,
        untitledIndex: meta.untitledIndex ?? undefined,
        languageId: typeof meta.languageId === "string" ? meta.languageId : PLAIN_TEXT_ID,
      });
    }
  }

  await Promise.all(opened);
  const { docs, order, activeId: current } = useDocs.getState();
  // If the user opened something while restoring, leave it in front.
  const restoredIds = new Set([...(session?.docs.map((d) => d.id) ?? []), ...boot.recovery.map((r) => r.docId)]);
  const userChoseTab = current !== null && !restoredIds.has(current);
  const active = session?.activeId && docs[session.activeId] ? session.activeId : order[0];
  if (active && !userChoseTab) {
    useDocs.setState({ activeId: null });
    activateDoc(active);
  }
  if (orphaned > 0) {
    toast("info", `Recovered unsaved changes in ${orphaned} document${orphaned > 1 ? "s" : ""}`);
  }
}
