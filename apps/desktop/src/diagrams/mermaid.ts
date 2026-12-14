/**
 * Mermaid rendering. The library (about 3 MB) is loaded the first time a
 * diagram is shown. It runs with `securityLevel: "strict"`: labels are
 * sanitized, click handlers and scripts in diagrams are disabled, and
 * nothing is fetched from the network.
 */
import { activeTheme } from "../theme";

type MermaidApi = typeof import("mermaid").default;

let loading: Promise<MermaidApi> | null = null;
let configured = "";
let seq = 0;
/** Mermaid's renderer is not re-entrant: renders run one at a time. */
let queue: Promise<unknown> = Promise.resolve();

export function mermaidTheme(): "dark" | "default" {
  return activeTheme().kind === "dark" ? "dark" : "default";
}

async function api(theme: "dark" | "default"): Promise<MermaidApi> {
  loading ??= import("mermaid").then((m) => m.default);
  const m = await loading;
  if (configured !== theme) {
    m.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme,
      // SVG text instead of HTML labels, so exported images and PDFs
      // render the same as the preview (HTML labels cannot be rasterized).
      htmlLabels: false,
      flowchart: { htmlLabels: false },
      suppressErrorRendering: true,
    });
    configured = theme;
  }
  return m;
}

/** Configure Mermaid again before the next render (another user of the
 *  library may have changed its settings). */
export function resetMermaidConfig(): void {
  configured = "";
}

export type MermaidResult = { ok: true; svg: string; type: string } | { ok: false; message: string; line: number | null };

/** Render Mermaid source to an SVG string, or describe why it is invalid. */
export function renderMermaid(code: string, theme: "dark" | "default" = mermaidTheme()): Promise<MermaidResult> {
  const run = async (): Promise<MermaidResult> => {
    const id = `saras-mermaid-${++seq}`;
    try {
      const m = await api(theme);
      const parsed = await m.parse(code);
      const { svg } = await m.render(id, code);
      return { ok: true, svg, type: parsed ? parsed.diagramType : "unknown" };
    } catch (e) {
      return { ok: false, ...describeError(e) };
    } finally {
      // Mermaid leaves its scratch elements behind when rendering fails.
      document.getElementById(id)?.remove();
      document.getElementById(`d${id}`)?.remove();
    }
  };
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}

export function describeError(e: unknown): { message: string; line: number | null } {
  const err = e as { message?: string; str?: string; hash?: { line?: number; loc?: { first_line?: number } } };
  let message = (err?.message ?? err?.str ?? String(e)).trim();
  let line: number | null = null;
  if (typeof err?.hash?.loc?.first_line === "number") line = err.hash.loc.first_line;
  else if (typeof err?.hash?.line === "number") line = err.hash.line + 1;
  else {
    const m = /line (\d+)/i.exec(message);
    if (m) line = Number(m[1]);
  }
  if (/No diagram type detected/i.test(message)) {
    message = "This is not a Mermaid diagram: the first line must name a diagram type, such as flowchart, sequenceDiagram or classDiagram.";
  }
  return { message, line };
}

/** Mermaid source from a fenced block's language tag. */
export function isMermaidFence(lang: string): boolean {
  return /^(mermaid|mmd)$/i.test(lang.trim());
}
