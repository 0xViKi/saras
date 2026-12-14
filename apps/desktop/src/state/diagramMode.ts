import { create } from "zustand";

/** Excalidraw documents shown as JSON text instead of the whiteboard. */
export const useDiagramMode = create<{ text: Record<string, true> }>(() => ({ text: {} }));

export function showAsText(docId: string, asText: boolean): void {
  useDiagramMode.setState((s) => {
    const text = { ...s.text };
    if (asText) text[docId] = true;
    else delete text[docId];
    return { text };
  });
}

export function isWhiteboardLanguage(languageId: string): boolean {
  return languageId === "Excalidraw";
}
