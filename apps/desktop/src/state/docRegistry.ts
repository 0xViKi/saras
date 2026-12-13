import type { EditorState, EditorView, Text, TransactionSpec } from "@saras/editor";

/**
 * Editor buffers, kept outside React state.
 *
 * Document text lives in CodeMirror `EditorState` objects only, never in a
 * React or zustand store, so typing does not cause React re-renders and
 * large documents are not copied. One `EditorView` displays one buffer at a
 * time; switching tabs swaps the view's state, which preserves each
 * document's undo history, selections and folds.
 */
interface Buffer {
  state: EditorState;
  /** Text as last loaded from or saved to disk, for dirty checks. */
  savedText: Text;
  scrollTop: number;
  scrollLeft: number;
}

class DocRegistry {
  private buffers = new Map<string, Buffer>();
  private view: EditorView | null = null;
  private viewDocId: string | null = null;

  add(id: string, state: EditorState, savedText: Text = state.doc): void {
    this.buffers.set(id, { state, savedText, scrollTop: 0, scrollLeft: 0 });
  }

  has(id: string): boolean {
    return this.buffers.has(id);
  }

  remove(id: string): void {
    if (this.viewDocId === id) this.viewDocId = null;
    this.buffers.delete(id);
  }

  /** Current state of a buffer (live from the view if it is displayed). */
  state(id: string): EditorState | undefined {
    if (id === this.viewDocId && this.view) return this.view.state;
    return this.buffers.get(id)?.state;
  }

  text(id: string): string | undefined {
    return this.state(id)?.doc.toString();
  }

  savedText(id: string): Text | undefined {
    return this.buffers.get(id)?.savedText;
  }

  setSavedText(id: string, text: Text): void {
    const b = this.buffers.get(id);
    if (b) b.savedText = text;
  }

  isModified(id: string): boolean {
    const b = this.buffers.get(id);
    const s = this.state(id);
    return !!b && !!s && !s.doc.eq(b.savedText);
  }

  /** Apply a transaction to a buffer whether or not it is displayed. */
  dispatch(id: string, spec: TransactionSpec): void {
    if (id === this.viewDocId && this.view) {
      this.view.dispatch(spec);
      return;
    }
    const b = this.buffers.get(id);
    if (b) b.state = b.state.update(spec).state;
  }

  /** Replace a buffer's state entirely (e.g. reload from disk). */
  replace(id: string, state: EditorState, savedText: Text = state.doc): void {
    const b = this.buffers.get(id);
    if (!b) return this.add(id, state, savedText);
    b.state = state;
    b.savedText = savedText;
    if (id === this.viewDocId && this.view) this.view.setState(state);
  }

  /** Show buffer `id` in `view`, stashing whatever it showed before. */
  show(view: EditorView, id: string | null): void {
    if (this.view === view && this.viewDocId === id) return;
    this.stash();
    this.view = view;
    this.viewDocId = id;
    const b = id ? this.buffers.get(id) : undefined;
    if (!b) return;
    view.setState(b.state);
    const { scrollTop, scrollLeft } = b;
    requestAnimationFrame(() => {
      if (this.viewDocId !== id) return;
      view.scrollDOM.scrollTop = scrollTop;
      view.scrollDOM.scrollLeft = scrollLeft;
    });
  }

  /** Save the displayed buffer's state and scroll position. */
  stash(): void {
    if (!this.view || !this.viewDocId) return;
    const b = this.buffers.get(this.viewDocId);
    if (!b) return;
    b.state = this.view.state;
    b.scrollTop = this.view.scrollDOM.scrollTop;
    b.scrollLeft = this.view.scrollDOM.scrollLeft;
  }

  detachView(view: EditorView): void {
    if (this.view !== view) return;
    this.stash();
    this.view = null;
    this.viewDocId = null;
  }

  activeView(): EditorView | null {
    return this.view;
  }

  displayedId(): string | null {
    return this.viewDocId;
  }

  scrollTop(id: string): number {
    if (id === this.viewDocId && this.view) return this.view.scrollDOM.scrollTop;
    return this.buffers.get(id)?.scrollTop ?? 0;
  }

  setScroll(id: string, top: number): void {
    const b = this.buffers.get(id);
    if (b) b.scrollTop = top;
  }
}

export const registry = new DocRegistry();
