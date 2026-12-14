import { useEffect, useRef, useState } from "react";
import { Button, IconButton } from "@saras/ui";
import { AlertTriangle, FileImage, FileText, Loader2, Maximize, Shapes, ZoomIn, ZoomOut } from "lucide-react";
import { docTitle, getDoc, useDocs } from "../../documents";
import { registry } from "../../state/docRegistry";
import { renderMermaid, mermaidTheme, type MermaidResult } from "../../diagrams/mermaid";
import { exportDiagram, standaloneSvg, svgToPng, type ExportFormat } from "../../diagrams/exporting";
import { mermaidToWhiteboard } from "../../diagrams/convert";
import { revealLine } from "../../diagrams/reveal";

const RENDER_DELAY_MS = 300;

/** Export background for each Mermaid theme (Mermaid draws no background). */
export const MERMAID_BACKGROUND = { dark: "#1e1e1e", default: "#ffffff" } as const;

/** Live preview of a Mermaid document. Invalid source keeps the last good
 *  diagram on screen, dimmed, under the error. */
export function MermaidPreview({ source }: { source: string }) {
  const exists = useDocs((s) => !!s.docs[source]);
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<Extract<MermaidResult, { ok: false }> | null>(null);
  const [rendering, setRendering] = useState(true);
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [theme, setTheme] = useState(mermaidTheme());
  const last = useRef<{ doc: unknown; theme: string } | null>(null);

  useEffect(() => {
    const onTheme = () => setTheme(mermaidTheme());
    window.addEventListener("saras:theme-applied", onTheme);
    return () => window.removeEventListener("saras:theme-applied", onTheme);
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;
    const tick = async () => {
      const doc = registry.state(source)?.doc;
      if (doc && (doc !== last.current?.doc || theme !== last.current?.theme)) {
        last.current = { doc, theme };
        setRendering(true);
        const r = await renderMermaid(doc.toString(), theme);
        if (cancelled) return;
        // A newer edit arrived while rendering: render again next tick.
        if (r.ok) {
          // Explicit pixel size, so "fit" only ever scales down.
          setSvg(standaloneSvg(r.svg, null).text);
          setError(null);
        } else {
          setError(r);
        }
        setRendering(false);
      }
      if (!cancelled) timer = setTimeout(() => void tick(), RENDER_DELAY_MS);
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [source, theme]);

  if (!exists) return <div className="tool__muted tool__pad">The previewed document was closed.</div>;
  const doc = getDoc(source);
  const title = doc ? docTitle(doc) : "diagram";

  const doExport = (format: ExportFormat) => {
    if (!svg) return;
    const background = MERMAID_BACKGROUND[theme];
    void exportDiagram(format, { name: title, nearPath: doc?.path ?? null, title }, {
      svg: async () => standaloneSvg(svg, background).text,
      png: () => svgToPng(svg, background, 2),
    });
  };

  return (
    <div className="diagram-preview" data-mermaid-preview>
      <div className="diagram-preview__bar">
        <IconButton size="sm" label="Zoom out" onClick={() => setZoom((z) => Math.max(0.25, (z === "fit" ? 1 : z) / 1.25))}>
          <ZoomOut size={14} />
        </IconButton>
        <button type="button" className="diagram-preview__zoom" onClick={() => setZoom(zoom === "fit" ? 1 : "fit")} title="Toggle fit / 100%">
          {zoom === "fit" ? "Fit" : `${Math.round(zoom * 100)}%`}
        </button>
        <IconButton size="sm" label="Zoom in" onClick={() => setZoom((z) => Math.min(8, (z === "fit" ? 1 : z) * 1.25))}>
          <ZoomIn size={14} />
        </IconButton>
        <IconButton size="sm" label="Fit to window" onClick={() => setZoom("fit")}>
          <Maximize size={14} />
        </IconButton>
        {rendering && <Loader2 size={14} className="spin" aria-label="Rendering" />}
        <span className="diagram-preview__spacer" />
        <Button size="sm" variant="ghost" disabled={!svg} onClick={() => void mermaidToWhiteboard(registry.state(source)?.doc.toString() ?? "", title)} data-mermaid-to-excalidraw>
          <Shapes size={14} /> Open in Whiteboard
        </Button>
        <Button size="sm" variant="ghost" disabled={!svg} onClick={() => doExport("svg")} data-mermaid-export="svg">
          <FileImage size={14} /> SVG
        </Button>
        <Button size="sm" variant="ghost" disabled={!svg} onClick={() => doExport("png")} data-mermaid-export="png">
          <FileImage size={14} /> PNG
        </Button>
        <Button size="sm" variant="ghost" disabled={!svg} onClick={() => doExport("pdf")} data-mermaid-export="pdf">
          <FileText size={14} /> PDF
        </Button>
      </div>
      {error && (
        <div className="diagram-preview__error" role="alert" data-mermaid-error={error.line ?? ""}>
          <AlertTriangle size={14} />
          <div>
            <strong>{error.line ? `Syntax error on line ${error.line}` : "The diagram cannot be drawn"}</strong>
            <pre>{error.message}</pre>
          </div>
          {error.line && (
            <Button size="sm" variant="ghost" onClick={() => revealLine(source, error.line!)}>
              Go to line
            </Button>
          )}
        </div>
      )}
      <div className={`diagram-preview__canvas ${zoom === "fit" ? "is-fit" : ""} ${error ? "is-stale" : ""}`} data-theme={theme}>
        {svg ? (
          <div
            className="diagram-preview__svg"
            style={zoom === "fit" ? undefined : { zoom }}
            // Mermaid output, sanitized by Mermaid itself (strict security level).
            dangerouslySetInnerHTML={{ __html: svg }}
            data-mermaid-svg
          />
        ) : (
          !error && <div className="tool__muted tool__pad">Rendering…</div>
        )}
      </div>
    </div>
  );
}
