/**
 * Session persistence and restoration: which folder and tabs were open,
 * where the cursor was, and the layout. Unsaved text is not stored here but
 * in the recovery table (see documents/changes.ts).
 */
import type { Bootstrap, RecoveryEntry } from "@saras/shared-types";
import { bookmarkLines, PLAIN_TEXT_ID, setBookmarksEffect } from "@saras/editor";
import { ipc } from "../ipc/client";
import { debounce } from "../lib/timing";
import { getSetting } from "../settings/store";
import { registry } from "./docRegistry";
import { restoreLayout, useLayout } from "./layout";
import { expandedList, openRecentFolder, useWorkspace } from "./workspace";
import {
  activateDoc,
  allDocIds,
  derive,
  FIRST_GROUP,
  groupIds,
  newUntitled,
  openFile,
  parseLayout,
  removeGroup,
  togglePin,
  useDocs,
  type EditorGroup,
} from "../documents";
import { toast } from "./ui";

const SESSION_VERSION = 2;

interface SessionDoc {
  id: string;
  path: string | null;
  untitledIndex: number | null;
  languageId: string;
  pinned: boolean;
  selection: { anchor: number; head: number } | null;
  scrollTop: number;
  /** Bookmarked line numbers. */
  bookmarks?: number[];
  /** Opened in the hex viewer by choice (large and binary files are
   *  detected again on restore). */
  viewer?: "hex";
}

interface SessionGroup {
  id: string;
  tabs: string[];
  activeId: string | null;
}

interface Session {
  version: number;
  workspace: { root: string; expanded: string[] } | null;
  docs: SessionDoc[];
  groups: SessionGroup[];
  editorLayout: unknown;
  activeGroupId: string;
  layout: unknown;
}

export function snapshotSession(): Session {
  const { docs, groups, layout: editorLayout, activeGroupId } = useDocs.getState();
  const ws = useWorkspace.getState();
  const layout = useLayout.getState();
  const kept = allDocIds()
    .map((id) => docs[id])
    .filter((d) => d !== undefined)
    .filter((d) => d.path !== null || d.dirty);
  const keptIds = new Set(kept.map((d) => d.id));
  return {
    version: SESSION_VERSION,
    workspace: ws.root ? { root: ws.root, expanded: expandedList() } : null,
    docs: kept.map((d) => {
      const state = registry.state(d.id);
      const sel = state?.selection.main;
      return {
        id: d.id,
        path: d.path,
        untitledIndex: d.untitledIndex,
        languageId: d.languageId,
        pinned: d.pinned,
        selection: sel ? { anchor: sel.anchor, head: sel.head } : null,
        scrollTop: registry.scrollTop(d.id),
        bookmarks: state ? bookmarkLines(state) : [],
        ...(d.viewer === "hex" ? { viewer: "hex" as const } : {}),
      };
    }),
    groups: groupIds(editorLayout).map((g) => {
      const group = groups[g]!;
      return {
        id: g,
        tabs: group.tabs.filter((t) => keptIds.has(t)),
        activeId: group.activeId && keptIds.has(group.activeId) ? group.activeId : null,
      };
    }),
    editorLayout,
    activeGroupId,
    layout: { sidebarVisible: layout.sidebarVisible, sidebarWidth: layout.sidebarWidth, zoom: layout.zoom, panelHeight: layout.panelHeight, aiVisible: layout.aiVisible, aiWidth: layout.aiWidth },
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
      if (s.groups !== prev.groups || s.layout !== prev.layout || s.activeGroupId !== prev.activeGroupId || s.docs !== prev.docs) {
        saveSessionSoon();
      }
    }),
    useWorkspace.subscribe((s, prev) => {
      if (s.root !== prev.root || s.expanded !== prev.expanded) saveSessionSoon();
    }),
    useLayout.subscribe(() => saveSessionSoon()),
  ];
  return () => unsubs.forEach((u) => u());
}

interface SessionV1 {
  version: 1;
  docs: SessionDoc[];
  activeId: string | null;
}

function parseSession(raw: unknown): Session | null {
  if (typeof raw !== "object" || raw === null) return null;
  const s = raw as Partial<Session> & { version?: number };
  if (!Array.isArray(s.docs)) return null;
  if (s.version === 1) {
    // One tab row before editor groups existed.
    const v1 = raw as SessionV1 & Partial<Session>;
    return {
      version: SESSION_VERSION,
      workspace: v1.workspace ?? null,
      docs: v1.docs,
      groups: [{ id: FIRST_GROUP, tabs: v1.docs.map((d) => d.id), activeId: v1.activeId }],
      editorLayout: { kind: "group", id: FIRST_GROUP },
      activeGroupId: FIRST_GROUP,
      layout: v1.layout,
    };
  }
  if (s.version !== SESSION_VERSION || !Array.isArray(s.groups)) return null;
  return s as Session;
}

function restoreBookmarks(d: SessionDoc): void {
  if (Array.isArray(d.bookmarks) && d.bookmarks.length && registry.has(d.id)) {
    registry.broadcast(d.id, [setBookmarksEffect.of(d.bookmarks.filter((n) => Number.isInteger(n)))]);
  }
}

/** Recreate the editor groups of a session, without tabs yet. */
function restoreGroups(session: Session): void {
  const ids = new Set(
    session.groups.filter((g) => typeof g?.id === "string" && Array.isArray(g.tabs)).map((g) => g.id),
  );
  const layout = parseLayout(session.editorLayout, ids);
  if (!layout) return;
  const groups: Record<string, EditorGroup> = {};
  for (const g of groupIds(layout)) groups[g] = { id: g, tabs: [], activeId: null };
  const activeGroupId = groups[session.activeGroupId] ? session.activeGroupId : groupIds(layout)[0]!;
  useDocs.setState((s) => derive({ ...s, layout, groups, activeGroupId }));
}

/** Put restored tabs in their session order, keeping any tab the user
 *  opened during the restore after them. */
function restoreTabOrder(session: Session, userChoseTab: boolean): void {
  useDocs.setState((s) => {
    const groups = { ...s.groups };
    for (const sg of session.groups) {
      const g = groups[sg.id];
      if (!g) continue;
      const wanted = sg.tabs.filter((t) => s.docs[t]);
      const extra = g.tabs.filter((t) => !wanted.includes(t));
      // A document restored into one group shows in the others as well.
      const tabs = [...wanted, ...extra];
      const activeId = userChoseTab && g.activeId ? g.activeId : sg.activeId && s.docs[sg.activeId] ? sg.activeId : (tabs[0] ?? null);
      groups[sg.id] = { ...g, tabs, activeId };
    }
    // Groups left empty by missing files are dropped.
    let layout = s.layout;
    for (const g of Object.values(groups)) {
      if (g.tabs.length === 0 && groupIds(layout).length > 1) {
        const next = removeGroup(layout, g.id);
        if (next) {
          layout = next;
          delete groups[g.id];
        }
      }
    }
    const activeGroupId = groups[s.activeGroupId] ? s.activeGroupId : groupIds(layout)[0]!;
    return derive({ ...s, groups, layout, activeGroupId });
  });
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
  if (session && getSetting("files.restoreSession")) restoreGroups(session);

  const restoreTabs = getSetting("files.restoreSession");
  if (restoreTabs && session?.workspace) {
    await openRecentFolder(session.workspace.root, session.workspace.expanded);
  }

  const opened: Promise<unknown>[] = [];
  const firstGroupOf = (id: string) => session?.groups.find((g) => g.tabs.includes(id))?.id;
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
        opened.push(
          openFile(d.path, { activate: false, groupId: firstGroupOf(d.id), restore, recovered: rec?.content, viewer: d.viewer === "hex" ? "hex" : undefined }).then(() => {
            if (d.pinned) togglePin(d.id);
            restoreBookmarks(d);
          }),
        );
      } else if (rec) {
        newUntitled({
          id: d.id,
          content: rec.content,
          untitledIndex: d.untitledIndex ?? undefined,
          languageId: d.languageId,
          groupId: firstGroupOf(d.id),
          activate: false,
        });
        restoreBookmarks(d);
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
        activate: false,
      });
    }
  }

  await Promise.all(opened);
  const { activeId: current } = useDocs.getState();
  // If the user opened something while restoring, leave it in front.
  const restoredIds = new Set([...(session?.docs.map((d) => d.id) ?? []), ...boot.recovery.map((r) => r.docId)]);
  const userChoseTab = current !== null && !restoredIds.has(current);
  if (restoreTabs && session) restoreTabOrder(session, userChoseTab);
  const { activeId, groups, activeGroupId } = useDocs.getState();
  if (!activeId) {
    // Nothing active in the focused group: show the first restored tab.
    const first = groups[activeGroupId]?.tabs[0];
    if (first) activateDoc(first, activeGroupId);
  }
  if (orphaned > 0) {
    toast("info", `Recovered unsaved changes in ${orphaned} document${orphaned > 1 ? "s" : ""}`);
  }
}
