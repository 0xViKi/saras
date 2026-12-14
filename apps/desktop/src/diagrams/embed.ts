/**
 * Diagrams inside the Markdown preview: ```mermaid blocks, and image links
 * to local .mmd/.mermaid/.excalidraw files. Linked files are read only
 * from inside the open folder (or the Markdown file's own folder when no
 * folder is open) and are rendered, never executed.
 */
import { ipc } from "../ipc/client";
import { basename, dirname, extname, isWithin, resolveRelative } from "../lib/paths";
import type { MarkdownDiagram } from "../tools/markdown";
import { useWorkspace } from "../state/workspace";
import { parseScene, sceneToSvg } from "./excalidraw";
import { renderMermaid } from "./mermaid";

const MAX_FILE = 8 * 1024 * 1024;
const CACHE_MAX = 60;
const cache = new Map<string, string>();

function remember(key: string, svg: string): string {
  cache.set(key, svg);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  return svg;
}

export type EmbedResult = { ok: true; svg: string; path: string | null } | { ok: false; message: string; path: string | null };

/** Where a linked diagram file is, or why it cannot be embedded. */
export function embeddedPath(markdownPath: string | null, href: string): { path: string } | { error: string } {
  if (!markdownPath) return { error: "Save the document to embed diagram files." };
  const clean = decodeURIComponent(href.split(/[?#]/)[0] ?? "");
  const path = resolveRelative(dirname(markdownPath), clean);
  if (!path) return { error: "Only relative links to diagram files can be embedded." };
  const root = useWorkspace.getState().root ?? dirname(markdownPath);
  if (!isWithin(root, path)) return { error: `${clean} is outside the open folder.` };
  return { path };
}

export async function renderEmbedded(d: MarkdownDiagram, markdownPath: string | null, theme: "dark" | "default"): Promise<EmbedResult> {
  if (d.kind === "mermaid") {
    const key = `m:${theme}:${d.source}`;
    const hit = cache.get(key);
    if (hit) return { ok: true, svg: hit, path: null };
    const r = await renderMermaid(d.source, theme);
    return r.ok ? { ok: true, svg: remember(key, r.svg), path: null } : { ok: false, message: r.message, path: null };
  }
  const where = embeddedPath(markdownPath, d.href);
  if ("error" in where) return { ok: false, message: where.error, path: null };
  const path = where.path;
  let content: string;
  try {
    content = (await ipc.readTextFile(path, undefined, MAX_FILE)).content;
  } catch (e) {
    return { ok: false, message: `${basename(path)}: ${e instanceof Error ? e.message : String(e)}`, path };
  }
  const key = `f:${theme}:${path}:${content}`;
  const hit = cache.get(key);
  if (hit) return { ok: true, svg: hit, path };
  try {
    if (extname(path) === "excalidraw") {
      return { ok: true, svg: remember(key, await sceneToSvg(parseScene(content), theme === "dark")), path };
    }
    const r = await renderMermaid(content, theme);
    return r.ok ? { ok: true, svg: remember(key, r.svg), path } : { ok: false, message: `${basename(path)}: ${r.message}`, path };
  } catch (e) {
    return { ok: false, message: `${basename(path)}: ${e instanceof Error ? e.message : String(e)}`, path };
  }
}
