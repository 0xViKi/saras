/** Minimal edits between two texts, for applying a new version of a
 *  document as small changes (cursor, folds and history survive). */
import { diff } from "@codemirror/merge";

export interface TextEdit {
  from: number;
  to: number;
  insert: string;
}

export function editsBetween(a: string, b: string): TextEdit[] {
  if (a === b) return [];
  const changes = diff(a, b, { scanLimit: 5000, timeout: 1000 });
  if (changes.length > 50000) return [{ from: 0, to: a.length, insert: b }];
  return changes.map((c) => ({ from: c.fromA, to: c.toA, insert: b.slice(c.fromB, c.toB) }));
}
