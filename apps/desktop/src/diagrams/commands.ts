/** Diagram commands: templates, previews, conversion and text/whiteboard
 *  switching. */
import type { Command } from "../commands/registry";
import { docTitle, getDoc, groupIds, newUntitled, openTool, splitEditor, useDocs } from "../documents";
import { registry } from "../state/docRegistry";
import { isWhiteboardLanguage, showAsText, useDiagramMode } from "../state/diagramMode";
import { openOverlay, reportError, toast } from "../state/ui";
import { mermaidToWhiteboard } from "./convert";
import { loadExcalidraw, serializeWith } from "./excalidraw";
import { MERMAID_TEMPLATES } from "./mermaidTemplates";
import { layoutArrows, WHITEBOARD_TEMPLATES } from "./whiteboardTemplates";

const activeDoc = () => {
  const s = useDocs.getState();
  const id = s.groups[s.activeGroupId]?.activeId;
  const d = id ? getDoc(id) : undefined;
  return d?.status === "ready" ? d : undefined;
};

const isMermaid = (languageId: string) => languageId === "Mermaid";

/** The group to the right of the active one (created if needed). */
function sideGroup(): string {
  const s = useDocs.getState();
  const ids = groupIds(s.layout);
  return ids[ids.indexOf(s.activeGroupId) + 1] ?? splitEditor("right", s.activeGroupId, null);
}

/** Preview a Mermaid document beside it. */
export function openMermaidPreview(docId: string, side = true): void {
  const doc = getDoc(docId);
  if (!doc) return;
  openTool("mermaid", { source: docId, title: `Preview ${docTitle(doc)}`, groupId: side ? sideGroup() : undefined });
}

/** Open Mermaid source in a new editor with its preview beside it. */
export function openMermaidDocument(source: string): void {
  const id = newUntitled({ content: source.endsWith("\n") ? source : `${source}\n`, languageId: "Mermaid" });
  openMermaidPreview(id);
}

export async function newWhiteboard(templateId: string): Promise<void> {
  const t = WHITEBOARD_TEMPLATES.find((x) => x.id === templateId);
  if (!t) return;
  try {
    const lib = await loadExcalidraw();
    const elements = lib.convertToExcalidrawElements(layoutArrows(t.build()), { regenerateIds: false });
    newUntitled({ content: serializeWith(lib, { elements, appState: { viewBackgroundColor: "#ffffff" }, files: {} }), languageId: "Excalidraw" });
  } catch (e) {
    reportError("Could not create the whiteboard", e);
  }
}

/** Items for the template picker. */
export function diagramTemplates(): { id: string; label: string; detail: string; kind: "Whiteboard" | "Mermaid"; run: () => void }[] {
  return [
    ...WHITEBOARD_TEMPLATES.map((t) => ({ id: `wb:${t.id}`, label: t.label, detail: t.detail, kind: "Whiteboard" as const, run: () => void newWhiteboard(t.id) })),
    ...MERMAID_TEMPLATES.map((t) => ({ id: `mmd:${t.id}`, label: t.label, detail: "Mermaid source with a live preview", kind: "Mermaid" as const, run: () => openMermaidDocument(t.source) })),
  ];
}

export function diagramCommands(): Command[] {
  return [
    { id: "diagram.newFromTemplate", title: "New Diagram from Template…", category: "Diagram", run: () => openOverlay("diagramTemplates") },
    { id: "diagram.newWhiteboard", title: "New Whiteboard", category: "Diagram", run: () => void newWhiteboard("blank") },
    {
      id: "diagram.preview",
      title: "Open Diagram Preview to the Side",
      category: "Diagram",
      enabled: () => !!activeDoc() && isMermaid(activeDoc()!.languageId),
      run: () => {
        const d = activeDoc();
        if (!d) return;
        if (!isMermaid(d.languageId)) {
          toast("info", "The diagram preview is for Mermaid files", `${docTitle(d)} is ${d.languageId}.`);
          return;
        }
        openMermaidPreview(d.id);
      },
    },
    {
      id: "diagram.toWhiteboard",
      title: "Convert Mermaid to Whiteboard",
      category: "Diagram",
      enabled: () => !!activeDoc() && isMermaid(activeDoc()!.languageId),
      run: () => {
        const d = activeDoc();
        if (d) void mermaidToWhiteboard(registry.state(d.id)?.doc.toString() ?? "", docTitle(d));
      },
    },
    {
      id: "diagram.toggleText",
      title: "Toggle Whiteboard / Text View",
      category: "Diagram",
      enabled: () => !!activeDoc() && isWhiteboardLanguage(activeDoc()!.languageId),
      run: () => {
        const d = activeDoc();
        if (d && isWhiteboardLanguage(d.languageId)) showAsText(d.id, !useDiagramMode.getState().text[d.id]);
      },
    },
  ];
}
