/**
 * Markdown to safe HTML for the preview. Images are shown as their alt
 * text (the app does not load local or remote images into the page), task
 * list checkboxes become symbols, and the result goes through the same
 * allow-list sanitizer as language-server documentation.
 */
import { Marked, type Tokens } from "marked";
import { sanitizeHtml } from "../lsp/sanitize";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

const marked = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    image({ text, href }: Tokens.Image) {
      return `<span class="md-image" title="${esc(href)}">[image: ${esc(text || href)}]</span>`;
    },
    checkbox({ checked }: Tokens.Checkbox) {
      return `<span class="md-task">${checked ? "☑" : "☐"}</span> `;
    },
    link({ href, title, tokens }: Tokens.Link) {
      // Shown as text with the target in the tooltip; links do not navigate
      // the app window.
      return `<span class="md-link" title="${esc(title ? `${title} (${href})` : href)}">${this.parser.parseInline(tokens)}</span>`;
    },
    html({ text }: Tokens.HTML | Tokens.Tag) {
      // Raw HTML in Markdown is shown as text.
      return esc(text);
    },
  },
});

export function renderMarkdown(text: string): string {
  return sanitizeHtml(marked.parse(text, { async: false }) as string);
}
