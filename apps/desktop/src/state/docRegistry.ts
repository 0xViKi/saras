import { Annotation, Transaction, type ChangeSet, type EditorState, type EditorView, type StateEffect, type Text, type TransactionSpec } from "@saras/editor";

/**
 * Editor buffers, kept outside React state.
 *
 * Document text lives in CodeMirror `EditorState` objects only, never in a
 * React or zustand store, so typing does not cause React re-renders and
 * large documents are not copied.
 *
 * Each editor group has one `EditorView`. A document shown in several
 * groups has one *instance* (an `EditorState`) per group, so every group
 * keeps its own selection, scroll position and undo history. Edits made in
 * one instance are replayed in the others, annotated with `syncEdit` and
 * kept out of their undo history.
 */

/** Marks transactions that replay an edit made in another instance. */
export const syncEdit = Annotation.define<boolean>();

interface Instance {
  state: EditorState;
  scrollTop: number;
  scrollLeft: number;
}

interface Buffer {
  /** Text as last loaded from or saved to disk, for dirty checks. */
  savedText: Text;
  /** Instances by group id. */
  instances: Map<string, Instance>;
}

interface GroupView {
  view: EditorView;
  docId: string | null;
}

/** Creates the state for a new instance of a document in a group. */
export type InstanceFactory = (docId: string, groupId: string, text: string, from: EditorState | undefined) => EditorState;

class DocRegistry {
  private buffers = new Map<string, Buffer>();
  private views = new Map<string, GroupView>();
  private focusedGroup: string | null = null;
  private factory: InstanceFactory | null = null;

  setFactory(factory: InstanceFactory): void {
    this.factory = factory;
  }

  /** Register a new document with its first instance. */
  add(id: string, groupId: string, state: EditorState, savedText: Text = state.doc): void {
    this.buffers.set(id, { savedText, instances: new Map([[groupId, { state, scrollTop: 0, scrollLeft: 0 }]]) });
  }

  has(id: string): boolean {
    return this.buffers.has(id);
  }

  /** Forget a document and all its instances. */
  remove(id: string): void {
    for (const gv of this.views.values()) if (gv.docId === id) gv.docId = null;
    this.buffers.delete(id);
  }

  /** Forget one group's instance of a document (its tab closed there). */
  removeInstance(id: string, groupId: string): void {
    const gv = this.views.get(groupId);
    if (gv?.docId === id) gv.docId = null;
    this.buffers.get(id)?.instances.delete(groupId);
  }

  /** Move an instance to another group (tab dragged between groups). */
  moveInstance(id: string, from: string, to: string): void {
    const b = this.buffers.get(id);
    if (!b || from === to) return;
    const live = this.liveState(id, from);
    const inst = b.instances.get(from);
    this.removeInstance(id, from);
    if (inst && live && !b.instances.has(to)) b.instances.set(to, { ...inst, state: live });
  }

  private liveState(id: string, groupId: string): EditorState | undefined {
    const gv = this.views.get(groupId);
    if (gv && gv.docId === id) return gv.view.state;
    return this.buffers.get(id)?.instances.get(groupId)?.state;
  }

  /** The group whose instance is preferred for reads and edits. */
  private primaryGroup(id: string): string | undefined {
    const b = this.buffers.get(id);
    if (!b) return undefined;
    if (this.focusedGroup && b.instances.has(this.focusedGroup)) return this.focusedGroup;
    return b.instances.keys().next().value;
  }

  /** Current state of a document: a given group's instance, or the
   *  focused one. All instances hold the same text. */
  state(id: string, groupId?: string): EditorState | undefined {
    const g = groupId ?? this.primaryGroup(id);
    return g ? this.liveState(id, g) : undefined;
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

  /** Apply a transaction to one instance (the focused one by default) and
   *  replay its text changes in the others. */
  dispatch(id: string, spec: TransactionSpec, groupId?: string): void {
    const g = groupId ?? this.primaryGroup(id);
    const b = this.buffers.get(id);
    if (!g || !b) return;
    const gv = this.views.get(g);
    if (gv && gv.docId === id) {
      // The view's update listener calls `propagate`.
      gv.view.dispatch(spec);
      return;
    }
    const inst = b.instances.get(g);
    if (!inst) return;
    const tr = inst.state.update(spec);
    inst.state = tr.state;
    if (tr.docChanged) this.propagate(id, g, tr.changes);
  }

  /** Apply effects (language, options) to every instance of a document. */
  broadcast(id: string, effects: StateEffect<unknown>[]): void {
    const b = this.buffers.get(id);
    if (!b) return;
    for (const g of b.instances.keys()) {
      const gv = this.views.get(g);
      if (gv && gv.docId === id) gv.view.dispatch({ effects });
      else {
        const inst = b.instances.get(g)!;
        inst.state = inst.state.update({ effects }).state;
      }
    }
  }

  /** Replay an edit made in `fromGroup` in all other instances. */
  propagate(id: string, fromGroup: string, changes: ChangeSet): void {
    const b = this.buffers.get(id);
    if (!b) return;
    const spec = { changes, annotations: [syncEdit.of(true), Transaction.addToHistory.of(false)] };
    for (const [g, inst] of b.instances) {
      if (g === fromGroup) continue;
      const gv = this.views.get(g);
      if (gv && gv.docId === id) gv.view.dispatch(spec);
      else inst.state = inst.state.update(spec).state;
    }
  }

  /** Rebuild every instance of a document with new text (reload from
   *  disk). Selections are clamped to the new text. */
  reset(id: string, text: string, savedText?: (state: EditorState) => Text): void {
    const b = this.buffers.get(id);
    if (!b || !this.factory) return;
    for (const g of [...b.instances.keys()]) {
      const old = this.liveState(id, g);
      const state = this.factory(id, g, text, old);
      b.instances.get(g)!.state = state;
      const gv = this.views.get(g);
      if (gv && gv.docId === id) gv.view.setState(state);
    }
    const any = this.state(id);
    if (any && savedText) b.savedText = savedText(any);
  }

  /** Show document `id` in a group's view, creating that group's instance
   *  if needed and stashing whatever the view showed before. */
  show(groupId: string, view: EditorView, id: string | null): void {
    let gv = this.views.get(groupId);
    if (gv && gv.view === view && gv.docId === id) return;
    if (gv) this.stash(groupId);
    gv = { view, docId: null };
    this.views.set(groupId, gv);
    const b = id ? this.buffers.get(id) : undefined;
    if (!id || !b) return;
    let inst = b.instances.get(groupId);
    if (!inst) {
      if (!this.factory) return;
      const from = this.state(id);
      inst = { state: this.factory(id, groupId, from?.doc.toString() ?? "", from), scrollTop: 0, scrollLeft: 0 };
      // Start where the source instance was scrolled.
      const src = this.primaryGroup(id);
      const srcInst = src ? b.instances.get(src) : undefined;
      const srcView = src ? this.views.get(src) : undefined;
      inst.scrollTop = srcView?.docId === id ? srcView.view.scrollDOM.scrollTop : (srcInst?.scrollTop ?? 0);
      b.instances.set(groupId, inst);
    }
    gv.docId = id;
    view.setState(inst.state);
    const { scrollTop, scrollLeft } = inst;
    requestAnimationFrame(() => {
      if (this.views.get(groupId)?.docId !== id) return;
      view.scrollDOM.scrollTop = scrollTop;
      view.scrollDOM.scrollLeft = scrollLeft;
    });
  }

  /** Save a group view's state and scroll position into its instance. */
  stash(groupId: string): void {
    const gv = this.views.get(groupId);
    if (!gv?.docId) return;
    const inst = this.buffers.get(gv.docId)?.instances.get(groupId);
    if (!inst) return;
    inst.state = gv.view.state;
    inst.scrollTop = gv.view.scrollDOM.scrollTop;
    inst.scrollLeft = gv.view.scrollDOM.scrollLeft;
  }

  detachView(groupId: string, view: EditorView): void {
    const gv = this.views.get(groupId);
    if (!gv || gv.view !== view) return;
    this.stash(groupId);
    this.views.delete(groupId);
  }

  setFocusedGroup(groupId: string): void {
    this.focusedGroup = groupId;
  }

  /** The view of the focused group. */
  activeView(): EditorView | null {
    return this.focusedGroup ? (this.views.get(this.focusedGroup)?.view ?? null) : null;
  }

  viewOf(groupId: string): EditorView | null {
    return this.views.get(groupId)?.view ?? null;
  }

  /** Document shown in a group (the focused group by default). */
  displayedId(groupId?: string): string | null {
    const g = groupId ?? this.focusedGroup;
    return g ? (this.views.get(g)?.docId ?? null) : null;
  }

  isFocusedInstance(id: string, groupId: string): boolean {
    return this.focusedGroup === groupId && this.views.get(groupId)?.docId === id;
  }

  scrollTop(id: string, groupId?: string): number {
    const g = groupId ?? this.primaryGroup(id);
    if (!g) return 0;
    const gv = this.views.get(g);
    if (gv && gv.docId === id) return gv.view.scrollDOM.scrollTop;
    return this.buffers.get(id)?.instances.get(g)?.scrollTop ?? 0;
  }

  setScroll(id: string, top: number, groupId?: string): void {
    const g = groupId ?? this.primaryGroup(id);
    const inst = g ? this.buffers.get(id)?.instances.get(g) : undefined;
    if (inst) inst.scrollTop = top;
  }

  /** Groups holding an instance of the document. */
  instanceGroups(id: string): string[] {
    return [...(this.buffers.get(id)?.instances.keys() ?? [])];
  }
}

export const registry = new DocRegistry();
