/**
 * Feeds the editor's change markers: for each open file in the repository,
 * the staged (index) version it is compared with. A base is fetched again
 * only when the file's index blob id changes.
 */
import { setChangeBase } from "@saras/editor";
import { ipc } from "../ipc/client";
import { setChangeBaseProvider } from "../documents/buffers";
import { getDoc, useDocs } from "../documents/store";
import { getSetting, useSettings } from "../settings/store";
import { registry } from "./docRegistry";
import { repoPath, useGit } from "./git";

interface Base {
  /** Index blob id the text came from. */
  id: string;
  text: string | null;
}

const bases = new Map<string, Base>();

/** The base for a new editor state of `docId` (see `changeMarkers`). */
export function changeBaseFor(docId: string): string | null {
  if (!getSetting("git.gutterIndicators")) return null;
  return bases.get(docId)?.text ?? null;
}

function apply(docId: string, text: string | null): void {
  if (registry.has(docId)) registry.broadcast(docId, [setChangeBase.of(getSetting("git.gutterIndicators") ? text : null)]);
}

let running = false;
let again = false;

/** Bring every open document's base up to date. */
export async function syncBases(): Promise<void> {
  if (running) {
    again = true;
    return;
  }
  running = true;
  try {
    do {
      again = false;
      await syncOnce();
    } while (again);
  } finally {
    running = false;
  }
}

async function syncOnce(): Promise<void> {
  const { repo, phase } = useGit.getState();
  const docs = Object.values(useDocs.getState().docs).filter((d) => d.status === "ready" && d.path);
  const wanted = new Map<string, string>();
  if (repo && phase === "ready") {
    for (const d of docs) {
      const rel = repoPath(d.path!);
      if (rel) wanted.set(d.id, rel);
    }
  }
  // Documents that left the repository (or closed) lose their base.
  for (const id of [...bases.keys()]) {
    if (!wanted.has(id)) {
      bases.delete(id);
      apply(id, null);
    }
  }
  if (!repo || wanted.size === 0) return;
  let ids: Record<string, string>;
  try {
    ids = await ipc.gitIndexIds(repo.root, [...new Set(wanted.values())]);
  } catch {
    return;
  }
  for (const [docId, rel] of wanted) {
    const id = ids[rel];
    const have = bases.get(docId);
    if (!id) {
      // Not in the index (untracked): nothing to compare with.
      if (have) {
        bases.delete(docId);
        apply(docId, null);
      }
      continue;
    }
    if (have?.id === id) continue;
    try {
      const content = await ipc.gitFile(repo.root, null, rel);
      if (!getDoc(docId) || useGit.getState().repo !== repo) continue;
      const text = content.text ?? null;
      bases.set(docId, { id, text });
      apply(docId, text);
    } catch {
      // The file vanished from the index meanwhile; the next sync settles it.
    }
  }
}

let installed = false;

export function installGitGutter(): void {
  if (installed) return;
  installed = true;
  setChangeBaseProvider(changeBaseFor);
  let version = -1;
  let repo = useGit.getState().repo;
  useGit.subscribe((s) => {
    if (s.version !== version || s.repo !== repo) {
      version = s.version;
      repo = s.repo;
      void syncBases();
    }
  });
  // Newly ready documents.
  let readyIds = "";
  useDocs.subscribe((s) => {
    const ids = Object.values(s.docs)
      .filter((d) => d.status === "ready" && d.path)
      .map((d) => `${d.id}:${d.path}`)
      .join("|");
    if (ids !== readyIds) {
      readyIds = ids;
      void syncBases();
    }
  });
  let enabled = getSetting("git.gutterIndicators");
  useSettings.subscribe(() => {
    const e = getSetting("git.gutterIndicators");
    if (e !== enabled) {
      enabled = e;
      for (const [id, b] of bases) apply(id, b.text);
    }
  });
}
