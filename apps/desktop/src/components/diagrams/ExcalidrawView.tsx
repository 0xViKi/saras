import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@saras/ui";
import { AlertTriangle, FileCode2, FileImage, FileText, Loader2 } from "lucide-react";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { docTitle, isEditable, type DocMeta } from "../../documents";
import { onBufferChanged } from "../../documents/changes";
import { registry } from "../../state/docRegistry";
import { showAsText } from "../../state/diagramMode";
import { activeTheme } from "../../theme";
import { loadExcalidraw, parseScene, sceneToPng, sceneToSvg, serializeWith, type ExcalidrawLib, type Scene } from "../../diagrams/excalidraw";
import { exportDiagram, type ExportFormat } from "../../diagrams/exporting";
import { copyText } from "../../tools/source";

/** How long after the last canvas change the document text is updated. */
const SYNC_MS = 250;

/**
 * An .excalidraw document as a whiteboard. The document's text stays the
 * source of truth: canvas edits are written back to it (so saving, dirty
 * state, recovery and undo-from-text keep working), and text changes made
 * elsewhere (reload from disk, the text view) are loaded into the canvas.
 */
export function ExcalidrawView({ doc }: { doc: DocMeta }) {
  const [lib, setLib] = useState<ExcalidrawLib | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dark, setDark] = useState(activeTheme().kind === "dark");
  const api = useRef<ExcalidrawImperativeAPI | null>(null);
  /** The text the canvas currently shows (last read or written). */
  const shown = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Canvas changes are written to the document only after the user acts
   *  on the canvas: Excalidraw also reports changes while it loads (fonts,
   *  normalising older files), and those must not make the file dirty. */
  const interacted = useRef(false);
  const editable = isEditable(doc);

  useEffect(() => {
    loadExcalidraw().then(setLib, (e) => setLoadError(e instanceof Error ? e.message : String(e)));
    const onTheme = () => setDark(activeTheme().kind === "dark");
    window.addEventListener("saras:theme-applied", onTheme);
    return () => window.removeEventListener("saras:theme-applied", onTheme);
  }, []);

  // The scene the canvas opens with; a parse error is shown instead.
  const initial = useMemo(() => {
    const text = registry.state(doc.id)?.doc.toString() ?? "";
    try {
      const scene = parseScene(text);
      shown.current = text;
      return { scene, error: null };
    } catch (e) {
      return { scene: null, error: e instanceof Error ? e.message : String(e) };
    }
    // Parsed once per document; later text changes go through updateScene.
  }, [doc.id]);

  // Load text changes made outside the canvas.
  useEffect(() => {
    if (!lib || !initial.scene) return;
    let last = registry.state(doc.id)?.doc;
    const poll = setInterval(() => {
      const d = registry.state(doc.id)?.doc;
      if (!d || d === last) return;
      last = d;
      const text = d.toString();
      if (text === shown.current || !api.current) return;
      try {
        const scene = parseScene(text);
        shown.current = text;
        const restored = lib.restore(scene, null, null);
        interacted.current = false;
        api.current.updateScene({ elements: restored.elements, appState: { viewBackgroundColor: restored.appState.viewBackgroundColor } });
        if (Object.keys(restored.files).length) api.current.addFiles(Object.values(restored.files));
      } catch {
        // Invalid text: keep the canvas as it is until the text is fixed.
      }
    }, 300);
    return () => clearInterval(poll);
  }, [lib, initial.scene, doc.id]);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const writeBack = (scene: Scene) => {
    if (!lib || !editable) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const text = serializeWith(lib, scene);
      if (!interacted.current) {
        // Excalidraw's own form of what the file holds: the baseline that
        // later user edits are compared with.
        shown.current = text;
        return;
      }
      if (text === shown.current) return;
      const state = registry.state(doc.id);
      if (!state) return;
      shown.current = text;
      registry.dispatch(doc.id, { changes: { from: 0, to: state.doc.length, insert: text }, userEvent: "input.whiteboard" });
      onBufferChanged(doc.id);
    }, SYNC_MS);
  };

  const currentScene = (): Scene | null => {
    const a = api.current;
    if (!a) return null;
    return { elements: a.getSceneElements(), appState: a.getAppState(), files: a.getFiles() };
  };

  const doExport = (format: ExportFormat) => {
    const scene = currentScene();
    if (!scene) return;
    const title = docTitle(doc);
    void exportDiagram(format, { name: title, nearPath: doc.path, title }, { svg: () => sceneToSvg(scene, dark), png: () => sceneToPng(scene, dark, 2) });
  };

  if (initial.error) {
    return (
      <div className="diagram-error" role="alert" data-whiteboard-error>
        <AlertTriangle size={18} />
        <div>
          <strong>This drawing cannot be shown as a whiteboard</strong>
          <p>{initial.error}</p>
        </div>
        <Button onClick={() => showAsText(doc.id, true)} data-whiteboard-as-text>
          <FileCode2 size={14} /> Open as Text
        </Button>
      </div>
    );
  }
  if (loadError) return <div className="tool__muted tool__pad">The whiteboard could not be loaded: {loadError}</div>;

  return (
    <div className="whiteboard" data-whiteboard={doc.id}>
      <div className="diagram-preview__bar">
        <span className="ai-muted">{editable ? "Whiteboard" : "Whiteboard (read-only)"}</span>
        <span className="diagram-preview__spacer" />
        <Button size="sm" variant="ghost" onClick={() => showAsText(doc.id, true)} data-whiteboard-as-text>
          <FileCode2 size={14} /> Open as Text
        </Button>
        <Button size="sm" variant="ghost" disabled={!lib} onClick={() => doExport("svg")} data-whiteboard-export="svg">
          <FileImage size={14} /> SVG
        </Button>
        <Button size="sm" variant="ghost" disabled={!lib} onClick={() => doExport("png")} data-whiteboard-export="png">
          <FileImage size={14} /> PNG
        </Button>
        <Button size="sm" variant="ghost" disabled={!lib} onClick={() => doExport("pdf")} data-whiteboard-export="pdf">
          <FileText size={14} /> PDF
        </Button>
      </div>
      <div
        className="whiteboard__canvas"
        onPointerDownCapture={() => {
          interacted.current = true;
        }}
        onKeyDownCapture={() => {
          interacted.current = true;
        }}
        onDropCapture={() => {
          interacted.current = true;
        }}
        onPasteCapture={() => {
          interacted.current = true;
        }}
      >
        {lib ? (
          <lib.Excalidraw
            excalidrawAPI={(a) => {
              api.current = a;
              // Text drawn before its font finished loading is cached in a
              // fallback font: redraw text elements once fonts are ready.
              const redraw = () => {
                if (api.current !== a) return;
                const els = a.getSceneElementsIncludingDeleted();
                if (!els.some((e) => e.type === "text")) return;
                a.updateScene({ elements: els.map((e) => (e.type === "text" ? lib.newElementWith(e, {}) : e)), captureUpdate: lib.CaptureUpdateAction.NEVER });
              };
              void document.fonts.ready.then(() => setTimeout(redraw, 50));
              document.fonts.addEventListener("loadingdone", redraw, { once: true });
            }}
            initialData={{ ...initial.scene!, appState: { ...initial.scene!.appState, theme: dark ? "dark" : "light" }, scrollToContent: true }}
            theme={dark ? "dark" : "light"}
            viewModeEnabled={!editable}
            onChange={(elements, appState, files) => writeBack({ elements, appState, files })}
            UIOptions={{
              canvasActions: { loadScene: false, saveToActiveFile: false, saveAsImage: false, export: false, clearCanvas: true, changeViewBackgroundColor: true, toggleTheme: false },
              tools: { image: true },
            }}
            aiEnabled={false}
            onLinkOpen={(element, event) => {
              // Links inside the drawing (to other elements) stay in Excalidraw.
              if (element.link && lib.isElementLink(element.link)) return;
              // Web links never open in the app window: copy them instead.
              event.preventDefault();
              if (element.link) copyText(element.link, "Link copied: Saras does not open web pages");
            }}
            detectScroll
            handleKeyboardGlobally={false}
          >
            <lib.MainMenu>
              <lib.MainMenu.DefaultItems.ClearCanvas />
              <lib.MainMenu.DefaultItems.ChangeCanvasBackground />
              <lib.MainMenu.DefaultItems.Help />
            </lib.MainMenu>
            <lib.WelcomeScreen>
              <lib.WelcomeScreen.Hints.ToolbarHint />
              <lib.WelcomeScreen.Hints.HelpHint />
            </lib.WelcomeScreen>
          </lib.Excalidraw>
        ) : (
          <div className="editor-area__loading">
            <Loader2 size={18} className="spin" /> Loading the whiteboard…
          </div>
        )}
      </div>
    </div>
  );
}
