/** Path helpers that work for both Windows and POSIX paths without Node. */

const SEP = /[\\/]/;

export function basename(path: string): string {
  const parts = path.split(SEP).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

export function dirname(path: string): string {
  const idx = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (idx < 0) return "";
  if (idx === 0) return path[0]!;
  // Keep the separator for a Windows drive root ("C:\").
  if (idx === 2 && path[1] === ":") return path.slice(0, 3);
  return path.slice(0, idx);
}

export function separatorOf(path: string): string {
  return path.includes("\\") && !path.includes("/") ? "\\" : "/";
}

export function join(dir: string, name: string): string {
  const sep = separatorOf(dir);
  return dir.endsWith("/") || dir.endsWith("\\") ? dir + name : dir + sep + name;
}

export function extname(path: string): string {
  const name = basename(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** Path of `path` relative to `root`, with "/" separators, or null if outside. */
export function relative(root: string, path: string): string | null {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const r = norm(root);
  const p = norm(path);
  const windows = /^[a-zA-Z]:/.test(r);
  const eq = (a: string, b: string) => (windows ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (eq(p, r)) return "";
  const prefix = p.slice(0, r.length + 1);
  if (eq(prefix, r + "/")) return p.slice(r.length + 1);
  return null;
}

/** True if `path` is `ancestor` or inside it. */
export function isWithin(ancestor: string, path: string): boolean {
  return relative(ancestor, path) !== null;
}

export function samePath(a: string, b: string): boolean {
  return relative(a, b) === "";
}

/** Replace the `from` prefix of `path` with `to` (after a rename/move). */
export function rebase(path: string, from: string, to: string): string | null {
  const rel = relative(from, path);
  if (rel === null) return null;
  return rel === "" ? to : join(to, rel.split("/").join(separatorOf(to)));
}

/** Resolve a relative link (with "/" or "\" separators, "." and "..")
 *  against a directory. Returns null for absolute links. */
export function resolveRelative(dir: string, link: string): string | null {
  if (/^([a-zA-Z]:)?[\\/]/.test(link)) return null;
  const sep = separatorOf(dir);
  const parts = dir.replace(/[\\/]+$/, "").split(SEP);
  for (const seg of link.split(SEP)) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (parts.length > 1) parts.pop();
    } else parts.push(seg);
  }
  return parts.join(sep) || sep;
}
