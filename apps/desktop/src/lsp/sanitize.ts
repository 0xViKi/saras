/**
 * Language servers send Markdown, which the LSP client renders to HTML.
 * That HTML comes from a program reading the user's project, so only a
 * small set of formatting elements is kept: no scripts, styles, event
 * handlers, images, forms, frames or links that could navigate the app.
 */

const ALLOWED = new Set([
  "P", "DIV", "SPAN", "PRE", "CODE", "EM", "STRONG", "B", "I", "U", "S", "DEL", "INS", "SUB", "SUP", "SMALL", "MARK", "KBD",
  "UL", "OL", "LI", "DL", "DT", "DD", "BLOCKQUOTE", "HR", "BR",
  "H1", "H2", "H3", "H4", "H5", "H6",
  "TABLE", "THEAD", "TBODY", "TR", "TH", "TD",
  "A",
]);

/** Elements removed together with their content. */
const DROP = new Set(["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "TEMPLATE", "NOSCRIPT", "SVG", "MATH", "FORM", "INPUT", "TEXTAREA", "SELECT", "BUTTON", "LINK", "META", "BASE", "IMG", "VIDEO", "AUDIO", "SOURCE", "CANVAS"]);

/** Attributes kept (only these, on any allowed element). */
const KEEP_ATTRS = new Set(["class", "title"]);

export function sanitizeHtml(html: string): string {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  clean(tpl.content);
  return tpl.innerHTML;
}

function clean(node: ParentNode): void {
  for (const child of [...node.childNodes]) {
    if (child.nodeType === Node.ELEMENT_NODE) {
      const el = child as Element;
      const tag = el.tagName.toUpperCase();
      if (DROP.has(tag)) {
        el.remove();
        continue;
      }
      clean(el);
      if (!ALLOWED.has(tag)) {
        // Keep the text, lose the element.
        el.replaceWith(...el.childNodes);
        continue;
      }
      for (const attr of [...el.attributes]) {
        const keep = KEEP_ATTRS.has(attr.name.toLowerCase()) && !(attr.name === "class" && /[^\w\s-]/.test(attr.value));
        if (!keep) el.removeAttribute(attr.name);
      }
      if (tag === "A") {
        // Links would navigate the application window; show them as text.
        const span = document.createElement("span");
        span.className = "lsp-link";
        span.append(...el.childNodes);
        el.replaceWith(span);
      }
    } else if (child.nodeType !== Node.TEXT_NODE) {
      child.remove();
    }
  }
}
