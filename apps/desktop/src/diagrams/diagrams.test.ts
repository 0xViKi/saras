// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { resolveRelative } from "../lib/paths";
import { isDiagramHref, renderMarkdownWithDiagrams } from "../tools/markdown";
import { parseScene, SceneError } from "./excalidraw";
import { describeError } from "./mermaid";
import { MERMAID_TEMPLATES } from "./mermaidTemplates";
import { layoutArrows, WHITEBOARD_TEMPLATES } from "./whiteboardTemplates";

describe("Markdown diagrams", () => {
  it("turns mermaid blocks and diagram image links into placeholders", () => {
    const { html, diagrams } = renderMarkdownWithDiagrams(
      "# T\n\n```mermaid\ngraph TD\n  A-->B\n```\n\n![flow](docs/flow.mmd)\n\n![pic](logo.png)\n\n```js\nlet a = 1;\n```\n",
    );
    expect(diagrams).toEqual([
      { kind: "mermaid", source: "graph TD\n  A-->B" },
      { kind: "file", href: "docs/flow.mmd", alt: "flow" },
    ]);
    expect(html).toContain('class="md-diagram md-diagram-0"');
    expect(html).toContain('class="md-diagram md-diagram-1"');
    // Other images and code are rendered as before.
    expect(html).toContain("[image: pic]");
    expect(html).toContain("let a = 1;");
    expect(html).not.toContain("<img");
  });

  it("escapes diagram source shown before rendering", () => {
    const { html } = renderMarkdownWithDiagrams("```mermaid\ngraph TD\n  A[<script>x</script>]\n```\n");
    expect(html).not.toContain("<script>");
  });

  it("only embeds relative links to diagram files", () => {
    expect(isDiagramHref("a.mmd")).toBe(true);
    expect(isDiagramHref("../b.excalidraw#x")).toBe(true);
    expect(isDiagramHref("https://example.com/a.mmd")).toBe(false);
    expect(isDiagramHref("//example.com/a.mmd")).toBe(false);
    expect(isDiagramHref("file:///etc/a.mmd")).toBe(false);
    expect(isDiagramHref("a.png")).toBe(false);
  });
});

describe("resolveRelative", () => {
  it("resolves . and .. segments", () => {
    expect(resolveRelative("/w/docs", "flow.mmd")).toBe("/w/docs/flow.mmd");
    expect(resolveRelative("/w/docs", "./a/../b.mmd")).toBe("/w/docs/b.mmd");
    expect(resolveRelative("/w/docs", "../../../x.mmd")).toBe("/x.mmd");
    expect(resolveRelative("C:\\w\\docs", "..\\d.mmd")).toBe("C:\\w\\d.mmd");
    expect(resolveRelative("/w", "/etc/x.mmd")).toBeNull();
    expect(resolveRelative("C:\\w", "D:\\x.mmd")).toBeNull();
  });
});

describe("Excalidraw scenes", () => {
  it("parses drawings and rejects other JSON", () => {
    expect(parseScene("").elements).toEqual([]);
    const s = parseScene(JSON.stringify({ type: "excalidraw", version: 2, elements: [{ id: "a" }], appState: { viewBackgroundColor: "#fff" } }));
    expect(s.elements).toHaveLength(1);
    expect(s.appState.viewBackgroundColor).toBe("#fff");
    expect(() => parseScene("{ nope")).toThrow(SceneError);
    expect(() => parseScene('{"type":"excalidrawlib","libraryItems":[]}')).toThrow(/library/);
    expect(() => parseScene('{"hello":1}')).toThrow(/not an Excalidraw drawing/);
  });
});

describe("templates", () => {
  it("connects arrows between shape edges", () => {
    const [a, b, arrow] = layoutArrows([
      { type: "rectangle", id: "a", x: 0, y: 0, width: 100, height: 50 },
      { type: "rectangle", id: "b", x: 300, y: 0, width: 100, height: 50 },
      { type: "arrow", x: 0, y: 0, start: { id: "a" }, end: { id: "b" } },
    ] as never[]) as unknown as { x: number; y: number; points: number[][] }[];
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(arrow!.x).toBeCloseTo(104);
    expect(arrow!.y).toBeCloseTo(25);
    expect(arrow!.points[1]![0]).toBeCloseTo(192);
  });

  it("has ten whiteboard diagram types plus a blank one, all with unique ids", () => {
    expect(WHITEBOARD_TEMPLATES.map((t) => t.id)).toEqual(["blank", "flowchart", "fishbone", "mindmap", "sequence", "architecture", "network", "uml", "erd", "dfd", "threat"]);
    for (const t of WHITEBOARD_TEMPLATES) {
      const ids = t.build().flatMap((e) => ((e as { id?: string }).id ? [(e as { id: string }).id] : []));
      expect(new Set(ids).size).toBe(ids.length);
      // Every arrow binds to shapes that exist.
      for (const e of t.build()) {
        const ar = e as { type: string; start?: { id: string }; end?: { id: string } };
        if (ar.type === "arrow" && ar.start) {
          expect(ids).toContain(ar.start.id);
          expect(ids).toContain(ar.end!.id);
        }
      }
    }
  });

  it("covers the Mermaid diagram types", () => {
    const first = MERMAID_TEMPLATES.map((t) => t.source.split(/\s/)[0]);
    expect(first).toEqual(["flowchart", "sequenceDiagram", "classDiagram", "stateDiagram-v2", "erDiagram", "gantt", "journey", "mindmap"]);
  });
});

describe("Mermaid errors", () => {
  it("finds the line of a parse error", () => {
    expect(describeError({ message: "Parse error on line 3:\n...", hash: { loc: { first_line: 3 } } })).toEqual({ message: "Parse error on line 3:\n...", line: 3 });
    expect(describeError(new Error("Lexical error on line 7. Unrecognized text."))?.line).toBe(7);
    expect(describeError(new Error("No diagram type detected matching given configuration for text: hi")).message).toMatch(/first line must name a diagram type/);
  });
});
