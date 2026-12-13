import type { Extension } from "@codemirror/state";
import { EditorView, layer, type LayerMarker } from "@codemirror/view";

class RulerMarker implements LayerMarker {
  constructor(
    readonly left: number,
    readonly height: number,
  ) {}

  draw(): HTMLElement {
    const el = document.createElement("div");
    el.className = "cm-ruler";
    this.adjust(el);
    return el;
  }

  update(el: HTMLElement, prev: RulerMarker): boolean {
    if (prev.left !== this.left || prev.height !== this.height) this.adjust(el);
    return true;
  }

  eq(other: RulerMarker): boolean {
    return other.left === this.left && other.height === this.height;
  }

  private adjust(el: HTMLElement) {
    el.style.left = `${this.left}px`;
    el.style.top = "0px";
    el.style.height = `${this.height}px`;
  }
}

/** Vertical lines at the given columns. Positions use the editor's
 *  character width, so they are exact for monospace fonts. */
export function rulers(columns: readonly number[]): Extension {
  if (columns.length === 0) return [];
  return [
    layer({
      above: true,
      class: "cm-rulerLayer",
      update: (update) => update.geometryChanged || update.viewportChanged,
      markers(view) {
        const scroller = view.scrollDOM.getBoundingClientRect();
        const line = view.contentDOM.querySelector(".cm-line");
        const padding = line ? parseFloat(getComputedStyle(line).paddingLeft) || 0 : 0;
        const contentLeft = view.contentDOM.getBoundingClientRect().left;
        const base = contentLeft - scroller.left + view.scrollDOM.scrollLeft + padding;
        const height = Math.max(view.contentHeight, view.scrollDOM.clientHeight);
        const width = view.defaultCharacterWidth;
        // Rulers never widen the scrollable area: one past the content's
        // right edge is not drawn.
        const limit = contentLeft - scroller.left + view.scrollDOM.scrollLeft + view.contentDOM.offsetWidth - 1;
        return columns
          .map((c) => Math.round(base + c * width))
          .filter((left) => left < limit)
          .map((left) => new RulerMarker(left, height));
      },
    }),
    EditorView.theme({
      ".cm-rulerLayer": { pointerEvents: "none" },
      ".cm-ruler": {
        position: "absolute",
        width: "1px",
        backgroundColor: "var(--editor-indent-guide)",
      },
    }),
  ];
}

/** Cursor shape: a thin line (default), a block or an underline. */
export function cursorStyle(style: "line" | "block" | "underline"): Extension {
  if (style === "line") return [];
  return EditorView.editorAttributes.of({ class: `cm-cursorStyle-${style}` });
}
