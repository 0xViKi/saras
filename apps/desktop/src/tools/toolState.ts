/**
 * Per-tab state for tool views: a tool tab unmounts when another tab is
 * shown, so its inputs are kept here (in memory, until the tab closes).
 */
import { createContext, useCallback, useContext, useState, type Dispatch, type SetStateAction } from "react";
import { useDocs } from "../documents";

const store = new Map<string, Map<string, unknown>>();

export const ToolTabContext = createContext<string>("");

/** Like useState, but the value survives the tool tab being hidden. */
export function useToolState<T>(key: string, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const tab = useContext(ToolTabContext);
  const bucket = store.get(tab) ?? new Map<string, unknown>();
  if (!store.has(tab)) store.set(tab, bucket);
  const [value, setValue] = useState<T>(() => (bucket.has(key) ? (bucket.get(key) as T) : typeof initial === "function" ? (initial as () => T)() : initial));
  const set = useCallback<Dispatch<SetStateAction<T>>>(
    (next) =>
      setValue((cur) => {
        const v = typeof next === "function" ? (next as (c: T) => T)(cur) : next;
        bucket.set(key, v);
        return v;
      }),
    [bucket, key],
  );
  return [value, set];
}

// Forget the state of closed tabs.
useDocs.subscribe((s) => {
  // Keys are "<doc id>:<tool id>".
  for (const key of store.keys()) if (!s.docs[key.slice(0, key.indexOf(":"))]) store.delete(key);
});
