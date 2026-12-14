/// <reference lib="webworker" />
/** Runs regular expressions off the UI thread, so a pathological pattern
 *  can be stopped by terminating the worker. */
import { runRegex, type RegexRequest } from "./regex";

declare const self: DedicatedWorkerGlobalScope;

self.onmessage = (e: MessageEvent<RegexRequest>) => {
  self.postMessage(runRegex(e.data));
};
