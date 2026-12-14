/// <reference lib="webworker" />
/** The formatting worker: runs transforms off the UI thread. */
import type { WorkerRequest } from "./protocol";
import { handleRequest } from "./transform";

declare const self: DedicatedWorkerGlobalScope;

self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  self.postMessage(await handleRequest(e.data));
};
