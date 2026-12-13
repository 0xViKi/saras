import { useEffect, useRef, useState } from "react";
import { docTitle, getDoc, useDocs } from "../../documents";
import { registry } from "../../state/docRegistry";
import { renderMarkdown } from "../../tools/markdown";

/** Live preview of a Markdown document, updated as it is edited. */
export function MarkdownPreview({ source }: { source: string }) {
  const exists = useDocs((s) => !!s.docs[source]);
  const [html, setHtml] = useState("");
  const last = useRef<unknown>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = () => {
      const doc = registry.state(source)?.doc;
      if (doc && doc !== last.current) {
        last.current = doc;
        setHtml(renderMarkdown(doc.toString()));
      }
      timer = setTimeout(tick, 250);
    };
    tick();
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [source]);
  if (!exists) return <div className="tool__muted tool__pad">The previewed document was closed.</div>;
  const doc = getDoc(source);
  return (
    <div className="md-preview" aria-label={`Preview of ${doc ? docTitle(doc) : "document"}`}>
      <article className="md-preview__body" data-md-preview dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}
