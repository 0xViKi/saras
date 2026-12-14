/**
 * AI commands (palette, menus, keybindings) and the helpers that attach
 * context. Actions only prepare a message: the user always presses Send.
 */
import type { Command } from "../commands/registry";
import { getDoc } from "../documents";
import { getSetting } from "../settings/store";
import { showAiSidebar, toggleAiSidebar } from "../state/layout";
import { ask, openOverlay, toast } from "../state/ui";
import { useWorkspace } from "../state/workspace";
import { addContext, newConversation, setDraftText, useChat } from "./chat";
import { activeTextDocId, diagnosticsItem, documentContext, fileContext, planWorkspace, selectionContext, terminalItem, workspaceContext, type ContextItem } from "./context";
import { ACTIONS, actionById, type ActionId } from "./prompt";

export type AttachKind = "selection" | "document" | "workspace" | "terminal" | "diagnostics" | "allDiagnostics";

const NOTHING: Record<AttachKind, string> = {
  selection: "Select some text in an editor first.",
  document: "Open a file in an editor first.",
  workspace: "Open a folder first.",
  terminal: "There is no terminal output to attach.",
  diagnostics: "There are no problems reported for the current file.",
  allDiagnostics: "No problems are reported.",
};

async function collect(kind: AttachKind): Promise<ContextItem | null> {
  switch (kind) {
    case "selection":
      return selectionContext();
    case "document":
      return documentContext();
    case "terminal":
      return terminalItem();
    case "diagnostics": {
      const id = activeTextDocId();
      const path = id ? getDoc(id)?.path : null;
      return path ? diagnosticsItem(path) : null;
    }
    case "allDiagnostics":
      return diagnosticsItem(null);
    case "workspace": {
      const plan = await planWorkspace();
      if (!plan) return null;
      if (!plan.files.length) {
        toast("info", "No files to attach", "The folder has no text files outside ignored folders.");
        return null;
      }
      const shown = plan.files.slice(0, 15).join("\n");
      const more = plan.files.length > 15 ? `\n… and ${plan.files.length - 15} more` : "";
      const choice = await ask({
        title: "Attach workspace files?",
        message: `${plan.files.length} file${plan.files.length === 1 ? "" : "s"} from ${useWorkspace.getState().name ?? "the folder"} will be attached, up to ${getSetting("ai.workspaceMaxKB")} KB in total${plan.truncated ? ` (${plan.total} files found; the limit is ${getSetting("ai.workspaceMaxFiles")})` : ""}. They are sent only when you press Send, and you can remove them before that.`,
        detail: shown + more,
        buttons: [
          { value: "attach", label: "Attach", variant: "primary" },
          { value: "cancel", label: "Cancel", variant: "ghost" },
        ],
        cancelValue: "cancel",
      });
      return choice === "attach" ? workspaceContext(plan) : null;
    }
  }
}

/** Attach context of a kind to the draft message. */
export async function addContextOf(kind: AttachKind, quiet = false): Promise<boolean> {
  const item = await collect(kind);
  if (!item) {
    if (!quiet && kind !== "workspace") toast("info", "Nothing attached", NOTHING[kind]);
    return false;
  }
  showAiSidebar();
  addContext(item);
  return true;
}

export async function addFileToContext(path: string): Promise<void> {
  const r = await fileContext(path);
  if ("error" in r) {
    toast("warning", "Could not attach the file", r.error);
    return;
  }
  showAiSidebar();
  addContext(r);
}

export function pickFilesForContext(): void {
  if (!useWorkspace.getState().root) {
    toast("info", "Open a folder first", "Files are picked from the open folder.");
    return;
  }
  openOverlay("aiFiles");
}

/** Prepare an action: put its prompt in the composer and attach the first
 *  context that applies. Nothing is sent. */
export async function chooseAction(id: ActionId): Promise<void> {
  const action = actionById(id);
  if (!action) return;
  showAiSidebar();
  if (useChat.getState().running) return;
  useChat.setState({ view: "chat" });
  setDraftText(action.prompt);
  for (const kind of action.context) {
    const ok = await addContextOf(kind as AttachKind, true);
    // Problems go together with the code they are about.
    if (ok && kind !== "diagnostics") break;
  }
}

export function aiCommands(): Command[] {
  const on = () => getSetting("ai.enabled");
  const hasText = () => on() && activeTextDocId() !== null;
  return [
    { id: "ai.toggle", title: "AI: Toggle Assistant", category: "AI", enabled: on, run: toggleAiSidebar },
    { id: "ai.newChat", title: "AI: New Chat", category: "AI", enabled: on, run: () => (showAiSidebar(), newConversation()) },
    { id: "ai.providers", title: "AI: Configure Providers", category: "AI", enabled: on, run: () => (showAiSidebar(), useChat.setState({ view: "providers" })) },
    { id: "ai.addSelection", title: "AI: Add Selection to Context", category: "AI", enabled: hasText, run: () => void addContextOf("selection") },
    { id: "ai.addFile", title: "AI: Add Current File to Context", category: "AI", enabled: hasText, run: () => void addContextOf("document") },
    { id: "ai.addFiles", title: "AI: Add Files to Context…", category: "AI", enabled: () => on() && useWorkspace.getState().root !== null, run: pickFilesForContext },
    { id: "ai.addWorkspace", title: "AI: Add Workspace to Context…", category: "AI", enabled: () => on() && useWorkspace.getState().root !== null, run: () => void addContextOf("workspace") },
    { id: "ai.addTerminal", title: "AI: Add Terminal Output to Context", category: "AI", enabled: on, run: () => void addContextOf("terminal") },
    { id: "ai.addProblems", title: "AI: Add Problems to Context", category: "AI", enabled: on, run: () => void addContextOf("allDiagnostics") },
    ...ACTIONS.map((a) => ({ id: `ai.action.${a.id}`, title: `AI: ${a.title}`, category: "AI", enabled: on, run: () => void chooseAction(a.id) })),
  ];
}
