import type { RegexRequest, RegexResult } from "./regex";

/** Longest a regular expression may run before it is stopped. */
export const REGEX_TIMEOUT_MS = 2000;

let worker: Worker | null = null;
let next = 1;
let pending: { id: number; resolve: (r: RegexResult) => void; timer: ReturnType<typeof setTimeout> } | null = null;

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL("./regexWorker.ts", import.meta.url), { type: "module", name: "saras-regex" });
  worker.onmessage = (e: MessageEvent<RegexResult>) => {
    if (pending && pending.id === e.data.id) {
      clearTimeout(pending.timer);
      const p = pending;
      pending = null;
      p.resolve(e.data);
    }
  };
  return worker;
}

/** Evaluate a regular expression. A newer call replaces an unfinished one;
 *  one that runs too long is stopped (the worker is replaced). */
export function evalRegex(req: Omit<RegexRequest, "id">): Promise<RegexResult> {
  if (pending) {
    // Still busy with an older request: it may be stuck, so start afresh.
    clearTimeout(pending.timer);
    pending.resolve({ id: pending.id, ok: false, error: "Superseded" });
    pending = null;
    worker?.terminate();
    worker = null;
  }
  const id = next++;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (pending?.id !== id) return;
      pending = null;
      worker?.terminate();
      worker = null;
      resolve({ id, ok: false, error: `Stopped after ${REGEX_TIMEOUT_MS / 1000} seconds. The pattern may backtrack catastrophically (for example nested quantifiers like (a+)+).` });
    }, REGEX_TIMEOUT_MS);
    pending = { id, resolve, timer };
    getWorker().postMessage({ ...req, id } satisfies RegexRequest);
  });
}
