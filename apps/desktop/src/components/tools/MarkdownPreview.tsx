import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { docTitle, getDoc, openFile, useDocs } from "../../documents";
import { registry } from "../../state/docRegistry";
import { renderMarkdownWithDiagrams, type MarkdownDiagram } from "../../tools/markdown";
import { renderEmbedded } from "../../diagrams/embed";
import { mermaidTheme } from "../../diagrams/mermaid";

/** Live preview of a Markdown document, updated as it is edited. Mermaid
 *  blocks and linked diagram files are drawn in place. */
export function MarkdownPreview({ source }: { source: string }) {
  const exists = useDocs((s) => !!s.docs[source]);
  const path = useDocs((s) => s.docs[source]?.path ?? null);
  const [view, setView] = useState<{ html: string; diagrams: MarkdownDiagram[] }>({ html: "", diagrams: [] });
  const [theme, setTheme] = useState(mermaidTheme());
  const body = useRef<HTMLElement>(null);
  const last = useRef<unknown>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = () => {
      const doc = registry.state(source)?.doc;
      if (doc && doc !== last.current) {
        last.current = doc;
        setView(renderMarkdownWithDiagrams(doc.toString()));
      }
      timer = setTimeout(tick, 250);
    };
    tick();
    const onTheme = () => setTheme(mermaidTheme());
    window.addEventListener("saras:theme-applied", onTheme);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener("saras:theme-applied", onTheme);
    };
  }, [source]);

  // Draw the diagrams into their placeholders.
  useLayoutEffect(() => {
    const root = body.current;
    if (!root) return;
    let cancelled = false;
    view.diagrams.forEach((d, i) => {
      const slot = root.querySelector<HTMLElement>(`.md-diagram-${i}`);
      if (!slot) return;
      void renderEmbedded(d, path, theme).then((r) => {
        if (cancelled || !slot.isConnected) return;
        const box = document.createElement("div");
        box.className = `md-diagram__render ${r.ok ? "" : "is-error"}`;
        box.dataset.mdDiagram = d.kind;
        if (r.ok) {
          // Mermaid and Excalidraw output (Mermaid sanitizes its own SVG).
          box.innerHTML = r.svg;
          if (r.path) {
            const p = r.path;
            box.title = `${p} (double-click to open)`;
            box.addEventListener("dblclick", () => void openFile(p));
          }
        } else {
          box.textContent = r.message;
          box.setAttribute("role", "note");
        }
        slot.replaceChildren(box);
      });
    });
    return () => {
      cancelled = true;
    };
  }, [view, theme, path]);

  if (!exists) return <div className="tool__muted tool__pad">The previewed document was closed.</div>;
  const doc = getDoc(source);
  return (
    <div className="md-preview" aria-label={`Preview of ${doc ? docTitle(doc) : "document"}`}>
      <article ref={body} className="md-preview__body" data-md-preview dangerouslySetInnerHTML={{ __html: view.html }} />
    </div>
  );
}
