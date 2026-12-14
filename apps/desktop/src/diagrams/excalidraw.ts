/**
 * Excalidraw scenes (.excalidraw files): parsing, serializing and image
 * export. The library is loaded on first use. Its fonts are served by the
 * app (see vite.config.ts); nothing is fetched from the network.
 */
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string | string[];
  }
}

export type ExcalidrawLib = typeof import("./excalidrawLib");

let loading: Promise<ExcalidrawLib> | null = null;

export function loadExcalidraw(): Promise<ExcalidrawLib> {
  // Must be absolute: font URLs are resolved against it.
  window.EXCALIDRAW_ASSET_PATH = new URL("/excalidraw-assets/", window.location.href).href;
  loading ??= import("./excalidrawLib").catch((e) => {
    loading = null;
    throw e;
  });
  return loading;
}

export interface Scene {
  elements: readonly ExcalidrawElement[];
  appState: Partial<AppState>;
  files: BinaryFiles;
}

export class SceneError extends Error {}

/** Parse a .excalidraw file. Empty text is an empty scene. */
export function parseScene(text: string): Scene {
  if (!text.trim()) return { elements: [], appState: {}, files: {} };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new SceneError(`The file is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  const d = data as { type?: unknown; elements?: unknown; appState?: unknown; files?: unknown };
  if (!d || typeof d !== "object" || !Array.isArray(d.elements) || (d.type !== undefined && d.type !== "excalidraw")) {
    throw new SceneError(d && typeof d === "object" && d.type === "excalidrawlib" ? "This is an Excalidraw library, not a drawing." : "This is not an Excalidraw drawing.");
  }
  return {
    elements: d.elements as ExcalidrawElement[],
    appState: (d.appState && typeof d.appState === "object" ? d.appState : {}) as Partial<AppState>,
    files: (d.files && typeof d.files === "object" ? d.files : {}) as BinaryFiles,
  };
}

/** Serialize a scene as Excalidraw's own file format. */
export async function serializeScene(scene: Scene): Promise<string> {
  const lib = await loadExcalidraw();
  return serializeWith(lib, scene);
}

export function serializeWith(lib: ExcalidrawLib, scene: Scene): string {
  return lib.serializeAsJSON(scene.elements, scene.appState, scene.files, "local") + "\n";
}

/** Render a scene as an SVG string. */
export async function sceneToSvg(scene: Scene, dark: boolean): Promise<string> {
  const lib = await loadExcalidraw();
  const restored = lib.restore({ elements: scene.elements, appState: scene.appState, files: scene.files }, null, null);
  const svg = await lib.exportToSvg({
    elements: restored.elements.filter((e) => !e.isDeleted),
    appState: { ...restored.appState, exportBackground: true, exportWithDarkMode: dark, exportEmbedScene: false },
    files: restored.files,
    exportPadding: 16,
  });
  return new XMLSerializer().serializeToString(svg);
}

/** Render a scene as PNG bytes. */
export async function sceneToPng(scene: Scene, dark: boolean, scale = 2): Promise<{ png: Uint8Array; width: number; height: number }> {
  const lib = await loadExcalidraw();
  const restored = lib.restore({ elements: scene.elements, appState: scene.appState, files: scene.files }, null, null);
  const elements = restored.elements.filter((e) => !e.isDeleted);
  const canvas = await lib.exportToCanvas({
    elements,
    appState: { ...restored.appState, exportBackground: true, exportWithDarkMode: dark, exportScale: scale },
    files: restored.files,
    exportPadding: 16,
  });
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
  if (!blob) throw new Error("the image could not be encoded");
  return { png: new Uint8Array(await blob.arrayBuffer()), width: Math.round(canvas.width / scale), height: Math.round(canvas.height / scale) };
}
