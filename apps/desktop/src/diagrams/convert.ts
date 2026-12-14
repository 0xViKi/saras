/** Mermaid to Excalidraw, through @excalidraw/mermaid-to-excalidraw.
 *  Flowcharts, sequence and class diagrams become editable shapes; other
 *  diagram types are placed as a single image. */
import { newUntitled } from "../documents";
import { reportError, toast } from "../state/ui";
import { loadExcalidraw, serializeWith } from "./excalidraw";
import { resetMermaidConfig } from "./mermaid";

export async function mermaidToScene(code: string): Promise<{ text: string; editable: boolean }> {
  const [lib, { parseMermaidToExcalidraw }] = await Promise.all([loadExcalidraw(), import("@excalidraw/mermaid-to-excalidraw")]);
  try {
    const { elements, files } = await parseMermaidToExcalidraw(code, { themeVariables: { fontSize: "16px" } });
    const converted = lib.convertToExcalidrawElements(elements as never, { regenerateIds: true });
    const editable = !converted.every((e) => e.type === "image");
    return { text: serializeWith(lib, { elements: converted, appState: { viewBackgroundColor: "#ffffff" }, files: (files ?? {}) as never }), editable };
  } finally {
    // The converter configures Mermaid for itself.
    resetMermaidConfig();
  }
}

/** Open Mermaid source as a new whiteboard. */
export async function mermaidToWhiteboard(code: string, title: string): Promise<void> {
  if (!code.trim()) return;
  try {
    const { text, editable } = await mermaidToScene(code);
    newUntitled({ content: text, languageId: "Excalidraw" });
    if (!editable) toast("info", "Placed as an image", `Only flowcharts, sequence and class diagrams become editable shapes; ${title} was added as a picture.`);
  } catch (e) {
    reportError("Could not convert the diagram", e);
  }
}
