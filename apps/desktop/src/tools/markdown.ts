/**
 * Markdown to safe HTML for the preview. Images are shown as their alt
 * text (the app does not load local or remote images into the page), task
 * list checkboxes become symbols, and the result goes through the same
 * allow-list sanitizer as language-server documentation.
 */
import { Marked, type RendererThis, type Tokens } from "marked";
import { sanitizeHtml } from "../lsp/sanitize";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

const baseRenderer = {
  image({ text, href }: Tokens.Image) {
    return `<span class="md-image" title="${esc(href)}">[image: ${esc(text || href)}]</span>`;
  },
  checkbox({ checked }: Tokens.Checkbox) {
    return `<span class="md-task">${checked ? "☑" : "☐"}</span> `;
  },
  link(this: RendererThis, { href, title, tokens }: Tokens.Link) {
    // Shown as text with the target in the tooltip; links do not navigate
    // the app window.
    return `<span class="md-link" title="${esc(title ? `${title} (${href})` : href)}">${this.parser.parseInline(tokens)}</span>`;
  },
  html({ text }: Tokens.HTML | Tokens.Tag) {
    // Raw HTML in Markdown is shown as text.
    return esc(text);
  },
};

const marked = new Marked({ gfm: true, breaks: false, renderer: baseRenderer });

export function renderMarkdown(text: string): string {
  return sanitizeHtml(marked.parse(text, { async: false }) as string);
}

/** A diagram in a Markdown document, rendered after the HTML is shown. */
export type MarkdownDiagram =
  /** A ```mermaid fenced block. */
  | { kind: "mermaid"; source: string }
  /** An image link to a local diagram file: ![alt](flow.mmd). */
  | { kind: "file"; href: string; alt: string };

const DIAGRAM_FILE = /\.(mmd|mermaid|excalidraw)$/i;

/** Whether an image link points at a local diagram file Saras can embed. */
export function isDiagramHref(href: string): boolean {
  return DIAGRAM_FILE.test(href.split(/[?#]/)[0] ?? "") && !/^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith("//");
}

/**
 * Markdown for the preview, with diagrams. Mermaid blocks and image links
 * to .mmd/.mermaid/.excalidraw files become numbered placeholders
 * (`md-diagram-N`) holding their source as text; the preview renders them.
 */
export function renderMarkdownWithDiagrams(text: string): {
  html: string;
  diagrams: MarkdownDiagram[];
} {
  const diagrams: MarkdownDiagram[] = [];
  const withDiagrams = new Marked({
    gfm: true,
    breaks: false,
    renderer: {
      ...baseRenderer,
      code({ text: code, lang }: Tokens.Code) {
        if (!lang || !/^(mermaid|mmd)$/i.test(lang.trim().split(/\s+/)[0] ?? "")) return false;
        diagrams.push({ kind: "mermaid", source: code });
        return `<div class="md-diagram md-diagram-${diagrams.length - 1}"><pre><code>${esc(code)}</code></pre></div>`;
      },
      image(token: Tokens.Image) {
        if (!isDiagramHref(token.href)) return baseRenderer.image(token);
        diagrams.push({ kind: "file", href: token.href, alt: token.text });
        return `<span class="md-diagram md-diagram-${diagrams.length - 1}" title="${esc(token.href)}">[diagram: ${esc(token.text || token.href)}]</span>`;
      },
    },
  });
  return {
    html: sanitizeHtml(withDiagrams.parse(text, { async: false }) as string),
    diagrams,
  };
}
