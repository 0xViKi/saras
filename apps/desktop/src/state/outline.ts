import { documentSymbols, supportsSymbols, type DocSymbol } from "@saras/editor";
import { create } from "zustand";
import { useDocs } from "../documents/store";
import { debounce } from "../lib/timing";
import { registry } from "./docRegistry";

/**
 * Symbols of the active document, for the Outline view and breadcrumbs.
 * Recomputed after edits (debounced) and when the active document changes,
 * so cursor moves never re-parse.
 */
interface OutlineState {
  docId: string | null;
  symbols: DocSymbol[];
  /** Whether the language has a syntax tree to take symbols from. */
  supported: boolean;
}

export const useOutline = create<OutlineState>(() => ({ docId: null, symbols: [], supported: true }));

function compute(): void {
  const id = useDocs.getState().activeId;
  const state = id ? registry.state(id) : undefined;
  if (!id || !state) {
    useOutline.setState({ docId: null, symbols: [], supported: true });
    return;
  }
  useOutline.setState({ docId: id, symbols: documentSymbols(state, 100), supported: supportsSymbols(state) });
}

const computeSoon = debounce(compute, 300);

/** Call after an edit or a language change in a document. */
export function outlineDocChanged(id: string): void {
  if (useDocs.getState().activeId === id) computeSoon();
}

useDocs.subscribe((s, prev) => {
  const id = s.activeId;
  if (id !== prev.activeId || (id && s.docs[id]?.status !== prev.docs[id]?.status)) {
    computeSoon.cancel();
    // The buffer may be created in the same tick; compute after it exists.
    queueMicrotask(compute);
  }
});
