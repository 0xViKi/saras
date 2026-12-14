/**
 * Exporting diagrams: SVG text, PNG (rasterized in the page) and PDF
 * (the PNG wrapped natively in a one-page PDF). Files are written only to
 * the path chosen in the save dialog.
 */
import { ipc } from "../ipc/client";
import { basename, dirname } from "../lib/paths";
import { reportError, toast } from "../state/ui";

export type ExportFormat = "svg" | "png" | "pdf";

const FILTERS: Record<ExportFormat, { name: string; ext: string }> = {
  svg: { name: "SVG image", ext: "svg" },
  png: { name: "PNG image", ext: "png" },
  pdf: { name: "PDF document", ext: "pdf" },
};

/** Size of an SVG from its width/height or viewBox. */
export function svgSize(svg: SVGSVGElement): { width: number; height: number } {
  const vb = svg.viewBox?.baseVal;
  const w = parseFloat(svg.getAttribute("width") ?? "");
  const h = parseFloat(svg.getAttribute("height") ?? "");
  if (vb && vb.width > 0 && vb.height > 0) {
    return { width: Number.isFinite(w) && !String(svg.getAttribute("width")).includes("%") ? w : vb.width, height: Number.isFinite(h) && !String(svg.getAttribute("height")).includes("%") ? h : vb.height };
  }
  return { width: Number.isFinite(w) ? w : 800, height: Number.isFinite(h) ? h : 600 };
}

/** A standalone SVG document with explicit pixel size (Mermaid emits
 *  width="100%" and a max-width style, which other programs mis-size). */
export function standaloneSvg(svgText: string, background: string | null): { text: string; width: number; height: number } {
  const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
  const svg = doc.documentElement as unknown as SVGSVGElement;
  if (svg.nodeName !== "svg") throw new Error("not an SVG image");
  const { width, height } = svgSize(svg);
  svg.setAttribute("width", String(Math.ceil(width)));
  svg.setAttribute("height", String(Math.ceil(height)));
  svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  svg.style.removeProperty("max-width");
  if (background) svg.style.setProperty("background-color", background);
  return { text: new XMLSerializer().serializeToString(svg), width: Math.ceil(width), height: Math.ceil(height) };
}

/** Rasterize an SVG to PNG bytes at `scale` × its size. */
export async function svgToPng(svgText: string, background: string | null, scale = 2): Promise<{ png: Uint8Array; width: number; height: number }> {
  const { text, width, height } = standaloneSvg(svgText, null);
  const url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    img.decoding = "sync";
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("the image could not be drawn"));
      img.src = url;
    });
    const max = 16384;
    const s = Math.min(scale, max / width, max / height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * s));
    canvas.height = Math.max(1, Math.round(height * s));
    const ctx = canvas.getContext("2d")!;
    if (background) {
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
    if (!blob) throw new Error("the image could not be encoded");
    return { png: new Uint8Array(await blob.arrayBuffer()), width, height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Ask where to save, then write the export. `make` produces the bytes. */
export async function exportDiagram(
  format: ExportFormat,
  opts: { name: string; nearPath: string | null; title: string },
  make: { svg: () => Promise<string>; png: () => Promise<{ png: Uint8Array; width: number; height: number }> },
): Promise<string | null> {
  const f = FILTERS[format];
  const stem = opts.name.replace(/\.[^.]+$/, "") || "diagram";
  try {
    const path = await ipc.exportDialog(`${stem}.${f.ext}`, opts.nearPath ? dirname(opts.nearPath) : null, f.name, [f.ext]);
    if (!path) return null;
    if (format === "svg") {
      await ipc.writeBinaryFile(path, new TextEncoder().encode(await make.svg()));
    } else {
      const r = await make.png();
      if (format === "png") await ipc.writeBinaryFile(path, r.png);
      // PDF pages are sized in points: 1 CSS pixel = 0.75 pt.
      else await ipc.exportPdf(path, r.png, r.width * 0.75, r.height * 0.75, opts.title);
    }
    toast("success", `Exported ${basename(path)}`);
    return path;
  } catch (e) {
    reportError(`Could not export ${f.name}`, e);
    return null;
  }
}
