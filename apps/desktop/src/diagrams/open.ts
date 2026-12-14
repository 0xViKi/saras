/** Opening diagrams from text (AI answers, Markdown). */
import { newUntitled } from "../documents";

/** Open Mermaid source in a new editor. */
export async function openMermaidFromText(code: string): Promise<void> {
  newUntitled({ content: code.endsWith("\n") ? code : `${code}\n`, languageId: "Mermaid" });
}
