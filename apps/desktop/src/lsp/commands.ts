/**
 * Commands for language servers: starting and stopping them, and the
 * editor features they provide (definition, references, rename, format,
 * signature help, workspace symbols, problems).
 */
import {
  findReferences,
  formatDocument,
  jumpToDeclaration,
  jumpToDefinition,
  jumpToImplementation,
  jumpToTypeDefinition,
  LSPPlugin,
  nextDiagnostic,
  previousDiagnostic,
  showSignatureHelp,
  type EditorView,
} from "@saras/editor";
import type { Command } from "../commands/registry";
import { getDoc, newUntitled, updateDoc, useDocs } from "../documents";
import { registry } from "../state/docRegistry";
import { useLayout } from "../state/layout";
import { ask, openOverlay, promptText, toast } from "../state/ui";
import { applyWorkspaceEdit, attachedServer, docLspState, restartServer, serverLog, startServer, stopAll, stopServer, useLsp, type WorkspaceEdit } from "./manager";
import type { ServerDef } from "./servers";

const activeDoc = () => {
  const id = useDocs.getState().activeId;
  return id ? getDoc(id) : undefined;
};
const activeView = (): EditorView | null => (activeDoc()?.status === "ready" ? registry.activeView() : null);

/** Explain why there is no language server for the active file, offering
 *  to start one when that is the reason. */
export async function explainNoServer(feature: string): Promise<void> {
  const state = docLspState(activeDoc());
  switch (state.kind) {
    case "off":
      toast("info", `${feature} needs a language server`, state.reason);
      return;
    case "resolving":
      toast("info", "Looking for language servers…", "Try again in a moment.");
      return;
    case "missing":
      await showInstallHelp(state.language, state.defs);
      return;
    case "available": {
      const status = state.info?.status;
      if (status === "starting") {
        toast("info", `${state.def.name} is starting`, "Try again when it is running.");
        return;
      }
      const choice = await ask({
        title: `${feature} needs a language server`,
        message: `${state.def.name} is installed but not running${status === "failed" ? ` (it failed: ${state.info?.error ?? "unknown error"})` : ""}. Language servers run code from your project (for example its build scripts and plug-ins), so Saras starts them only when you ask.`,
        buttons: [
          { value: "start", label: `Start ${state.def.name}`, variant: "primary" },
          { value: "cancel", label: "Cancel", variant: "ghost" },
        ],
        cancelValue: "cancel",
      });
      if (choice === "start") await startServer(state.def, state.root);
    }
  }
}

export async function showInstallHelp(language: string, defs: ServerDef[]): Promise<void> {
  await ask({
    title: `No language server found for ${language}`,
    message:
      "Saras does not install language servers. Install one of these so it is on your PATH, or set an absolute path in Settings (lsp.servers), then start it from the status bar.",
    detail: defs.map((d) => `${d.name} (${d.command})${d.install ? `\n    ${d.install}` : ""}`).join("\n"),
    buttons: [{ value: "ok", label: "Close", variant: "primary" }],
    cancelValue: "ok",
  });
}

/** Run an lsp-client command on the active editor, or explain why not. */
function withServer(feature: string, run: (view: EditorView) => boolean | void): () => void {
  return () => {
    const view = activeView();
    if (!view) return;
    if (!LSPPlugin.get(view)) {
      void explainNoServer(feature);
      return;
    }
    run(view);
  };
}

export async function startForActive(): Promise<void> {
  const state = docLspState(activeDoc());
  if (state.kind === "available") {
    if (state.info?.status === "running" || state.info?.status === "starting") toast("info", `${state.def.name} is already running`);
    else await startServer(state.def, state.root);
  } else await explainNoServer("This file");
}

function activeServerKey(): string | null {
  const state = docLspState(activeDoc());
  return state.kind === "available" && state.info ? state.key : null;
}

export async function showServerLog(key?: string): Promise<void> {
  const k = key ?? activeServerKey() ?? Object.keys(useLsp.getState().servers)[0];
  if (!k) {
    toast("info", "No language server has been started");
    return;
  }
  const text = await serverLog(k);
  const id = newUntitled({ content: text });
  // Generated text: closing it needs no prompt (editing it marks it dirty).
  updateDoc(id, { dirty: false });
}

/** Status bar menu for the active file's server. */
export async function serverMenu(): Promise<void> {
  const state = docLspState(activeDoc());
  if (state.kind !== "available") return explainNoServer("This file");
  const info = state.info;
  const running = info?.status === "running" || info?.status === "starting";
  const progress = info ? Object.values(info.progress) : [];
  const choice = await ask({
    title: state.def.name,
    message: running
      ? `Running for ${state.root}.${progress.length ? ` Working: ${progress.join(", ")}.` : ""}`
      : info?.status === "failed"
        ? `Stopped with an error: ${info.error ?? "unknown"}.`
        : "Not running. Language servers run code from your project, so Saras starts them only when you ask (or when lsp.autoStart is on).",
    buttons: running
      ? [
          { value: "restart", label: "Restart", variant: "primary" },
          { value: "stop", label: "Stop", variant: "danger" },
          { value: "log", label: "Show Log" },
          { value: "close", label: "Close", variant: "ghost" },
        ]
      : [
          { value: "start", label: "Start", variant: "primary" },
          ...(info ? [{ value: "log", label: "Show Log" }] : []),
          { value: "close", label: "Close", variant: "ghost" },
        ],
    cancelValue: "close",
  });
  if (choice === "start") await startServer(state.def, state.root);
  else if (choice === "restart") await restartServer(state.key);
  else if (choice === "stop") await stopServer(state.key);
  else if (choice === "log") await showServerLog(state.key);
}

interface PrepareRenameResult {
  range?: { start: { line: number; character: number }; end: { line: number; character: number } };
  start?: { line: number; character: number };
  end?: { line: number; character: number };
  placeholder?: string;
  defaultBehavior?: boolean;
}

/** Rename the symbol at the cursor across files. Changed documents are
 *  left unsaved so the user can review them. */
export async function renameSymbol(view: EditorView): Promise<void> {
  const plugin = LSPPlugin.get(view);
  if (!plugin) return explainNoServer("Rename");
  const client = plugin.client;
  const provider = client.serverCapabilities?.renameProvider;
  const serverName = attachedServer(useDocs.getState().activeId ?? "")?.def.name ?? "The language server";
  if (!provider) {
    toast("info", `${serverName} cannot rename symbols`);
    return;
  }
  client.sync();
  const head = view.state.selection.main.head;
  const position = plugin.toPosition(head);
  const textDocument = { uri: plugin.uri };
  const word = view.state.wordAt(head);
  let current = word ? view.state.sliceDoc(word.from, word.to) : "";
  if (typeof provider === "object" && provider.prepareProvider) {
    try {
      const prep = await client.request<unknown, PrepareRenameResult | null>("textDocument/prepareRename", { textDocument, position });
      if (!prep) {
        toast("info", "This symbol cannot be renamed");
        return;
      }
      const range = prep.range ?? (prep.start && prep.end ? { start: prep.start, end: prep.end } : null);
      if (prep.placeholder) current = prep.placeholder;
      else if (range) current = view.state.sliceDoc(plugin.fromPosition(range.start, plugin.syncedDoc), plugin.fromPosition(range.end, plugin.syncedDoc));
    } catch (err) {
      toast("warning", "This symbol cannot be renamed", err instanceof Error ? err.message : String(err));
      return;
    }
  }
  const newName = await promptText({
    title: "Rename symbol",
    message: `${serverName} renames ${current ? `“${current}”` : "the symbol"} everywhere it is used. Changed files are opened and left unsaved for you to review.`,
    value: current,
    okLabel: "Rename",
    validate: (v) => (v.trim() ? null : "Enter a name"),
  });
  if (newName === null || newName.trim() === current) return;
  client.sync();
  try {
    const edit = await client.request<unknown, WorkspaceEdit | null>("textDocument/rename", { textDocument, position, newName: newName.trim() });
    if (!edit || (!Object.keys(edit.changes ?? {}).length && !(edit.documentChanges ?? []).length)) {
      toast("info", "Nothing to rename");
      return;
    }
    await applyWorkspaceEdit(edit, "Rename");
  } catch (err) {
    toast("danger", "Rename failed", err instanceof Error ? err.message : String(err));
  }
}

export function showProblems(): void {
  useLayout.setState({ panelVisible: true, panelView: "problems", zen: false });
}

export function lspCommands(): Command[] {
  const hasEditor = () => activeView() !== null;
  const anyServer = () => Object.values(useLsp.getState().servers).some((s) => s.status === "running" || s.status === "starting");
  return [
    { id: "lsp.start", title: "Language Server: Start for Active File", category: "Language Server", enabled: hasEditor, run: startForActive },
    {
      id: "lsp.stop",
      title: "Language Server: Stop",
      category: "Language Server",
      enabled: () => activeServerKey() !== null,
      run: () => {
        const key = activeServerKey();
        if (key) void stopServer(key);
      },
    },
    { id: "lsp.stopAll", title: "Language Server: Stop All", category: "Language Server", enabled: anyServer, run: stopAll },
    {
      id: "lsp.restart",
      title: "Language Server: Restart",
      category: "Language Server",
      enabled: () => activeServerKey() !== null,
      run: () => {
        const key = activeServerKey();
        if (key) void restartServer(key);
      },
    },
    { id: "lsp.showLog", title: "Language Server: Show Log", category: "Language Server", run: () => showServerLog() },
    { id: "lsp.showMenu", title: "Language Server: Status", category: "Language Server", enabled: hasEditor, run: serverMenu },
    { id: "editor.goToDefinition", title: "Go to Definition", category: "Go", enabled: hasEditor, run: withServer("Go to Definition", jumpToDefinition) },
    { id: "editor.goToDeclaration", title: "Go to Declaration", category: "Go", enabled: hasEditor, run: withServer("Go to Declaration", jumpToDeclaration) },
    { id: "editor.goToTypeDefinition", title: "Go to Type Definition", category: "Go", enabled: hasEditor, run: withServer("Go to Type Definition", jumpToTypeDefinition) },
    { id: "editor.goToImplementation", title: "Go to Implementations", category: "Go", enabled: hasEditor, run: withServer("Go to Implementations", jumpToImplementation) },
    { id: "editor.findReferences", title: "Find All References", category: "Go", enabled: hasEditor, run: withServer("Find All References", findReferences) },
    {
      id: "editor.rename",
      title: "Rename Symbol",
      category: "Edit",
      enabled: hasEditor,
      run: () => {
        const view = activeView();
        if (view) void renameSymbol(view);
      },
    },
    {
      id: "editor.formatDocument",
      title: "Format Document",
      category: "Edit",
      enabled: hasEditor,
      run: withServer("Format Document", formatDocument),
    },
    { id: "editor.triggerParameterHints", title: "Trigger Parameter Hints", category: "Edit", enabled: hasEditor, run: withServer("Parameter hints", showSignatureHelp) },
    {
      id: "workbench.showWorkspaceSymbols",
      title: "Go to Symbol in Workspace…",
      category: "Go",
      run: () => (anyServer() ? openOverlay("workspaceSymbols") : void explainNoServer("Workspace symbols")),
    },
    { id: "workbench.showProblems", title: "Show Problems", category: "View", run: showProblems },
    {
      id: "editor.nextProblem",
      title: "Go to Next Problem in File",
      category: "Go",
      enabled: hasEditor,
      run: () => void (activeView() && nextDiagnostic(activeView()!)),
    },
    {
      id: "editor.previousProblem",
      title: "Go to Previous Problem in File",
      category: "Go",
      enabled: hasEditor,
      run: () => void (activeView() && previousDiagnostic(activeView()!)),
    },
  ];
}
