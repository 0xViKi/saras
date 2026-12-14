/** Opening diagrams from text (AI answers, Markdown). */
import { openMermaidDocument } from "./commands";

/** Open Mermaid source in a new editor with a live preview beside it. */
export async function openMermaidFromText(code: string): Promise<void> {
  openMermaidDocument(code);
}
