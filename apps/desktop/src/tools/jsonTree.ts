/** Flattening parsed JSON into rows for a virtualised tree view. */

export type JsonType = "object" | "array" | "string" | "number" | "boolean" | "null";

export interface JsonRow {
  /** Path segments from the root. */
  path: (string | number)[];
  key: string | number | null;
  depth: number;
  type: JsonType;
  /** Short display of the value (scalars) or size (containers). */
  preview: string;
  expandable: boolean;
  expanded: boolean;
}

export function typeOf(v: unknown): JsonType {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  return typeof v as JsonType;
}

export function pathKey(path: (string | number)[]): string {
  return JSON.stringify(path);
}

/** JavaScript-style accessor path: $.a.b[0]["odd key"]. */
export function formatPath(path: (string | number)[]): string {
  let s = "$";
  for (const p of path) {
    if (typeof p === "number") s += `[${p}]`;
    else if (/^[A-Za-z_$][\w$]*$/.test(p)) s += `.${p}`;
    else s += `[${JSON.stringify(p)}]`;
  }
  return s;
}

function preview(v: unknown): string {
  const t = typeOf(v);
  if (t === "array") return `[${(v as unknown[]).length}]`;
  if (t === "object") return `{${Object.keys(v as object).length}}`;
  if (t === "string") {
    const s = JSON.stringify(v);
    return s.length > 200 ? s.slice(0, 199) + "…\"" : s;
  }
  return String(v);
}

/** Visible rows, given which containers are expanded (by pathKey). The
 *  root is always expanded. Stops at `limit` rows. */
export function flatten(root: unknown, expanded: ReadonlySet<string>, limit = 200000): { rows: JsonRow[]; truncated: boolean } {
  const rows: JsonRow[] = [];
  let truncated = false;
  const visit = (v: unknown, key: string | number | null, path: (string | number)[], depth: number) => {
    if (rows.length >= limit) {
      truncated = true;
      return;
    }
    const t = typeOf(v);
    const expandable = (t === "object" || t === "array") && Object.keys(v as object).length > 0;
    const isOpen = expandable && (depth === 0 || expanded.has(pathKey(path)));
    rows.push({ path, key, depth, type: t, preview: preview(v), expandable, expanded: isOpen });
    if (!isOpen) return;
    if (t === "array") (v as unknown[]).forEach((c, i) => visit(c, i, [...path, i], depth + 1));
    else for (const [k, c] of Object.entries(v as Record<string, unknown>)) visit(c, k, [...path, k], depth + 1);
  };
  visit(root, null, [], 0);
  return { rows, truncated };
}

/** Every container path down to `depth` (for "expand to level N"). */
export function pathsToDepth(root: unknown, depth: number): Set<string> {
  const out = new Set<string>();
  const visit = (v: unknown, path: (string | number)[], d: number) => {
    const t = typeOf(v);
    if ((t !== "object" && t !== "array") || d >= depth || out.size > 100000) return;
    out.add(pathKey(path));
    for (const [k, c] of Object.entries(v as object)) visit(c, [...path, Array.isArray(v) ? Number(k) : k], d + 1);
  };
  visit(root, [], 0);
  return out;
}

/** Line and column of a JSON.parse error, when the engine reports a
 *  position. */
export function errorLocation(text: string, message: string): { line: number; column: number } | null {
  const pos = /position (\d+)/.exec(message);
  const lc = /line (\d+) column (\d+)/.exec(message);
  if (lc) return { line: Number(lc[1]), column: Number(lc[2]) };
  if (!pos) return null;
  const p = Number(pos[1]);
  const before = text.slice(0, p);
  const line = before.split("\n").length;
  return { line, column: p - before.lastIndexOf("\n") };
}
