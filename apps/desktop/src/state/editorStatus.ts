import { create } from "zustand";

/** Cursor information for the status bar, updated by the editor host. Kept in
 *  its own tiny store so cursor moves re-render only the status bar. */
export interface EditorStatus {
  line: number;
  column: number;
  selected: number;
  cursors: number;
  /** Offset of the main cursor. */
  head: number;
}

export const useEditorStatus = create<EditorStatus>(() => ({ line: 1, column: 1, selected: 0, cursors: 1, head: 0 }));
