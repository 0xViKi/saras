import type { DirEntry } from "@saras/shared-types";

export interface TreeRow {
  entry: DirEntry;
  depth: number;
  expanded: boolean;
  loading: boolean;
}

/**
 * Flatten the loaded parts of the tree into visible rows. Only expanded
 * directories contribute children, so the cost is proportional to what is
 * on screen, not to the size of the workspace.
 */
export function flattenTree(
  root: string,
  children: Readonly<Record<string, DirEntry[]>>,
  expanded: Readonly<Record<string, true>>,
  loading: Readonly<Record<string, true>>,
  opts: { showHidden: boolean; filter: string },
): TreeRow[] {
  const rows: TreeRow[] = [];
  const filter = opts.filter.trim().toLowerCase();
  const walk = (dir: string, depth: number) => {
    for (const entry of children[dir] ?? []) {
      if (entry.hidden && !opts.showHidden) continue;
      const isDir = entry.kind === "directory";
      const open = isDir && !!expanded[entry.path];
      if (filter && !isDir && !entry.name.toLowerCase().includes(filter)) continue;
      const start = rows.length;
      rows.push({ entry, depth, expanded: open, loading: open && !!loading[entry.path] });
      if (open) walk(entry.path, depth + 1);
      // With a filter, drop folders that ended up with no visible match.
      if (filter && isDir && rows.length === start + 1 && !entry.name.toLowerCase().includes(filter)) rows.pop();
    }
  };
  walk(root, 0);
  return rows;
}
