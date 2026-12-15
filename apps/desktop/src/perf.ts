/**
 * Start-up timing marks for the `SARAS_PERF` log (see perf.rs). Only mark
 * names travel to the native side; it adds the time. Nothing is sent when
 * the log is off.
 */
import type { PerfMark } from "@saras/shared-types";
import { ipc } from "./ipc/client";

let enabled = false;

export function enablePerf(on: boolean): void {
  enabled = on;
}

export function perfMark(mark: PerfMark): void {
  if (enabled) void ipc.perfMark(mark).catch(() => {});
}

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

/** Wait for the next painted frame. */
export async function afterPaint(): Promise<void> {
  await frame();
  await frame();
}

/** True when the active editor group shows document content: text editor
 *  lines, the large-file viewer, or a viewer/tool with any content. */
function contentVisible(): boolean {
  if (document.querySelector(".editor-area__loading")) return false;
  return !!(
    document.querySelector(".editor-host:not([hidden]) .cm-line") ||
    document.querySelector("[data-large-view] [data-line]") ||
    document.querySelector("[data-group-body] > :not(.editor-host):not(.editor-group__empty):not(.editor-group__drop)")
  );
}

/** Resolve once opened content has been painted (or after `timeoutMs`). */
export async function contentPainted(timeoutMs = 60000): Promise<void> {
  const end = performance.now() + timeoutMs;
  while (!contentVisible() && performance.now() < end) await frame();
  await afterPaint();
}
