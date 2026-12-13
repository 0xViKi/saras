import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { ChangeBatch, DroppedPath } from "@saras/shared-types";
import { isNativeShell } from "./client";

/** Typed subscriptions to events emitted by the native side. */
export function onWorkspaceChanged(handler: (batch: ChangeBatch) => void): Promise<UnlistenFn> {
  if (!isNativeShell()) return Promise.resolve(() => {});
  return listen<ChangeBatch>("workspace-changed", (e) => handler(e.payload));
}

/** Files or folders dropped onto the window (already access-granted). */
export function onOpenPaths(handler: (paths: DroppedPath[]) => void): Promise<UnlistenFn> {
  if (!isNativeShell()) return Promise.resolve(() => {});
  return listen<DroppedPath[]>("open-paths", (e) => handler(e.payload));
}
