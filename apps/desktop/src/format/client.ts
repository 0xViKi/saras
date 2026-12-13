/**
 * Runs transforms in the formatting worker. One worker serves all jobs;
 * cancelling terminates it (a formatter cannot be interrupted otherwise)
 * and the next job starts a new one.
 */
import { create } from "zustand";
import type { WorkerRequest, WorkerResponse } from "./protocol";

interface Job {
  id: number;
  label: string;
  resolve: (r: WorkerResponse) => void;
  reject: (e: Error) => void;
}

interface BusyState {
  /** Jobs running for longer than a moment (for the status bar). */
  visible: { id: number; label: string }[];
}

export const useFormatBusy = create<BusyState>(() => ({ visible: [] }));

let worker: Worker | null = null;
let nextId = 1;
const jobs = new Map<number, Job>();

export class CancelledError extends Error {
  constructor() {
    super("Cancelled");
    this.name = "CancelledError";
  }
}

function hide(id: number): void {
  useFormatBusy.setState((s) => ({ visible: s.visible.filter((j) => j.id !== id) }));
}

function failAll(error: Error): void {
  for (const job of jobs.values()) {
    hide(job.id);
    job.reject(error);
  }
  jobs.clear();
}

function getWorker(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: "saras-format" });
  w.onmessage = (e: MessageEvent<WorkerResponse>) => {
    const job = jobs.get(e.data.id);
    if (!job) return;
    jobs.delete(job.id);
    hide(job.id);
    job.resolve(e.data);
  };
  w.onerror = (e) => {
    e.preventDefault();
    w.terminate();
    if (worker === w) worker = null;
    failAll(new Error(`The formatting worker failed: ${e.message || "unknown error"}`));
  };
  worker = w;
  return w;
}

/** Run a transform. `label` is shown in the status bar if it takes a while. */
export function runTransform(req: Omit<WorkerRequest, "id">, label: string, timeoutMs = 60000): Promise<WorkerResponse> {
  const id = nextId++;
  return new Promise<WorkerResponse>((resolve, reject) => {
    const showTimer = setTimeout(() => {
      if (jobs.has(id)) useFormatBusy.setState((s) => ({ visible: [...s.visible, { id, label }] }));
    }, 300);
    const timeout = setTimeout(() => {
      if (jobs.has(id)) {
        cancelAll();
        reject(new Error(`${label} took longer than ${Math.round(timeoutMs / 1000)} seconds and was stopped.`));
      }
    }, timeoutMs);
    const done = () => {
      clearTimeout(showTimer);
      clearTimeout(timeout);
    };
    jobs.set(id, {
      id,
      label,
      resolve: (r) => {
        done();
        resolve(r);
      },
      reject: (e) => {
        done();
        reject(e);
      },
    });
    getWorker().postMessage({ ...req, id } satisfies WorkerRequest);
  });
}

/** Stop every running transform. */
export function cancelAll(): void {
  if (worker) {
    worker.terminate();
    worker = null;
  }
  failAll(new CancelledError());
}
