/**
 * Language servers: which server serves a document, starting and stopping
 * servers, and connecting documents to them.
 *
 * A server runs per (server definition, workspace folder). Every open file
 * of its languages inside that folder is opened on the server, whether or
 * not an editor shows it, and edits are sent incrementally. Servers start
 * only on a user action unless `lsp.autoStart` is on.
 */
import { create } from "zustand";
import {
  ChangeSet,
  LSPClient,
  LSPPlugin,
  lspClientExtensions,
  setDiagnostics,
  Text,
  Workspace,
  type Diagnostic,
  type EditorView,
  type Transport,
  type WorkspaceFile,
} from "@saras/editor";
import { refreshLspExtension, setLspProviders } from "../documents/buffers";
import { getDoc, groupsOf, openFile, useDocs, type DocMeta } from "../documents";
import { ipc } from "../ipc/client";
import { AppError } from "../ipc/errors";
import { basename, isWithin } from "../lib/paths";
import { platform } from "../lib/platform";
import { registry } from "../state/docRegistry";
import { useWorkspace } from "../state/workspace";
import { ask, toast } from "../state/ui";
import { getSetting, useSettings } from "../settings/store";
import { sanitizeHtml } from "./sanitize";
import { lspLanguageId, pathToUri, resolveServers, serversFor, uriToPath, type ServerDef } from "./servers";

export type ServerStatus = "starting" | "running" | "stopped" | "failed";

export interface ProblemEntry {
  uri: string;
  path: string | null;
  serverKey: string;
  diagnostics: LspDiagnostic[];
}

/** Diagnostic as the server sent it (LSP positions). */
export interface LspDiagnostic {
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
  severity?: number;
  message: string;
  source?: string;
  code?: string | number;
}

export interface ServerInfo {
  key: string;
  def: ServerDef;
  root: string;
  status: ServerStatus;
  error: string | null;
  /** Native process id (not the OS pid). */
  nativeId: number | null;
  /** Work-done progress titles currently running. */
  progress: Record<string, string>;
  /** window/logMessage and window/showMessage lines. */
  messages: string[];
}

interface LspState {
  servers: Record<string, ServerInfo>;
  /** Resolved program paths by command; null when not found. */
  resolved: Record<string, string | null>;
  problems: Record<string, ProblemEntry>;
  configErrors: string[];
}

export const useLsp = create<LspState>(() => ({ servers: {}, resolved: {}, problems: {}, configErrors: [] }));

const windows = () => platform() === "windows";

// ---------------------------------------------------------------------------
// Live objects (outside the store)

interface Live {
  client: LSPClient;
  workspace: SarasWorkspace | null;
  /** Documents opened on this server. */
  docs: Set<string>;
  handlers: Set<(m: string) => void>;
}

const live = new Map<string, Live>();
/** Document id -> key of the server it is attached to. */
const attachedTo = new Map<string, string>();

function setServer(key: string, patch: Partial<ServerInfo>): void {
  useLsp.setState((s) => {
    const cur = s.servers[key];
    if (!cur) return s;
    return { servers: { ...s.servers, [key]: { ...cur, ...patch } } };
  });
}

// ---------------------------------------------------------------------------
// Workspace: Saras documents as LSP files

interface SarasFile extends WorkspaceFile {
  docId: string;
  /** Edits since `doc`, composed; null when unknown (e.g. reloaded). */
  pending: ChangeSet | null;
}

class SarasWorkspace extends Workspace {
  files: SarasFile[] = [];

  constructor(
    client: LSPClient,
    readonly key: string,
  ) {
    super(client);
  }

  fileOf(docId: string): SarasFile | undefined {
    return this.files.find((f) => f.docId === docId);
  }

  override syncFiles() {
    const updates = [];
    for (const file of this.files) {
      const cur = registry.state(file.docId)?.doc;
      if (!cur || cur === file.doc) continue;
      let changes: ChangeSet | null = file.pending;
      if (changes && (changes.length !== file.doc.length || !changes.apply(file.doc).eq(cur))) changes = null;
      if (!changes) {
        if (file.doc.eq(cur)) {
          file.doc = cur;
          file.pending = ChangeSet.empty(cur.length);
          continue;
        }
        changes = ChangeSet.of({ from: 0, to: file.doc.length, insert: cur }, file.doc.length);
      }
      const prevDoc = file.doc;
      file.doc = cur;
      file.version++;
      file.pending = ChangeSet.empty(cur.length);
      updates.push({ file, prevDoc, changes });
    }
    // Editor plugins map server positions from what was last sent.
    for (const { file } of updates) {
      for (const view of viewsOf(file.docId)) LSPPlugin.get(view)?.clear();
    }
    return updates;
  }

  recordEdit(docId: string, changes: ChangeSet): void {
    const f = this.fileOf(docId);
    if (!f) return;
    f.pending = f.pending && f.pending.newLength === changes.length ? f.pending.compose(changes) : null;
  }

  openFile(): void {
    // Files are opened when documents attach, not when editors show them.
  }

  closeFile(): void {}

  override getFile(uri: string): SarasFile | null {
    return this.files.find((f) => f.uri === uri) ?? null;
  }

  override async requestFile(uri: string): Promise<WorkspaceFile | null> {
    const open = this.getFile(uri);
    if (open) return open;
    const path = uriToPath(uri, windows());
    if (!path) return null;
    try {
      const doc = await ipc.readTextFile(path, undefined, 8 * 1024 * 1024);
      return { uri, languageId: "", version: 0, doc: Text.of(doc.content.split("\n")), getView: () => null };
    } catch {
      return null;
    }
  }

  override updateFile(uri: string, update: Parameters<Workspace["updateFile"]>[1]): void {
    const f = this.getFile(uri);
    if (f) registry.dispatch(f.docId, update);
  }

  override async displayFile(uri: string): Promise<EditorView | null> {
    const path = uriToPath(uri, windows());
    if (!path) return null;
    const id = await openFile(path);
    if (!id) return null;
    return waitForView(id);
  }
}

function viewsOf(docId: string): EditorView[] {
  const views: EditorView[] = [];
  for (const g of groupsOf(docId)) {
    const v = registry.displayedId(g) === docId ? registry.viewOf(g) : null;
    if (v) views.push(v);
  }
  return views;
}

function viewOf(docId: string): EditorView | null {
  for (const g of groupsOf(docId)) {
    if (registry.displayedId(g) === docId) return registry.viewOf(g);
  }
  return null;
}

async function waitForView(docId: string, timeout = 3000): Promise<EditorView | null> {
  const start = performance.now();
  while (performance.now() - start < timeout) {
    const doc = getDoc(docId);
    if (doc?.status === "ready") {
      const v = registry.displayedId() === docId ? registry.activeView() : viewOf(docId);
      if (v) return v;
    } else if (!doc || doc.status === "error") return null;
    await new Promise((r) => setTimeout(r, 30));
  }
  return null;
}

// ---------------------------------------------------------------------------
// Which server for which document

let servers: ServerDef[] = [];

function reloadConfig(): void {
  const r = resolveServers(getSetting("lsp.servers"));
  servers = r.servers;
  useLsp.setState({ configErrors: r.errors });
}

/** Folder a document's server runs in: the open workspace if the file is
 *  inside it, otherwise none (single files get no server). */
function rootFor(doc: DocMeta): string | null {
  const root = useWorkspace.getState().root;
  return root && doc.path && isWithin(root, doc.path) ? root : null;
}

export interface DocServerChoice {
  def: ServerDef;
  /** Program found on this machine. */
  available: boolean;
}

/** Server definitions for a language, with whether each is installed.
 *  Resolves unknown commands in the background. */
export function choicesFor(language: string): DocServerChoice[] {
  const defs = serversFor(servers, language);
  const { resolved } = useLsp.getState();
  const unknown = defs.map((d) => d.command).filter((c) => !(c in resolved));
  if (unknown.length) void resolveCommands(unknown);
  return defs.map((def) => ({ def, available: !!resolved[def.command] }));
}

const resolving = new Set<string>();

async function resolveCommands(commands: string[]): Promise<void> {
  const todo = commands.filter((c) => !resolving.has(c));
  if (!todo.length) return;
  for (const c of todo) resolving.add(c);
  try {
    const found = await ipc.lspResolve(todo);
    const map: Record<string, string | null> = {};
    for (const c of todo) map[c] = found.find((f) => f.command === c)?.path ?? null;
    useLsp.setState((s) => ({ resolved: { ...s.resolved, ...map } }));
  } catch {
    // Outside the desktop shell; leave unresolved.
  } finally {
    for (const c of todo) resolving.delete(c);
  }
}

export function serverKey(def: ServerDef, root: string): string {
  return `${def.id}@${root}`;
}

/** The server a document would use (first installed one), and its key. */
export function serverForDoc(doc: DocMeta): { def: ServerDef; root: string; key: string } | null {
  const root = rootFor(doc);
  if (!root || !getSetting("lsp.enabled")) return null;
  const choice = choicesFor(doc.languageId).find((c) => c.available);
  if (!choice) return null;
  return { def: choice.def, root, key: serverKey(choice.def, root) };
}

// ---------------------------------------------------------------------------
// Starting and stopping

export async function startServer(def: ServerDef, root: string): Promise<void> {
  const key = serverKey(def, root);
  const existing = useLsp.getState().servers[key];
  if (existing && (existing.status === "starting" || existing.status === "running")) return;
  useLsp.setState((s) => ({
    servers: { ...s.servers, [key]: { key, def, root, status: "starting", error: null, nativeId: null, progress: {}, messages: [] } },
  }));

  const handlers = new Set<(m: string) => void>();
  let nativeId: number | null = null;
  const transport: Transport = {
    send(message) {
      if (nativeId === null) throw new Error("not connected");
      ipc.lspSend(nativeId, message).catch((e) => console.warn("[lsp] send failed", e));
    },
    subscribe: (h) => handlers.add(h),
    unsubscribe: (h) => handlers.delete(h),
  };

  let workspace: SarasWorkspace | null = null;
  const client = new LSPClient({
    rootUri: pathToUri(root),
    workspace: (c) => (workspace = new SarasWorkspace(c, key)),
    initializationOptions: def.initializationOptions,
    timeout: 15000,
    sanitizeHTML: sanitizeHtml,
    extensions: lspClientExtensions(),
    notificationHandlers: {
      "textDocument/publishDiagnostics": (_c, params) => {
        onDiagnostics(key, params);
        return true;
      },
      "window/logMessage": (_c, params: { type: number; message: string }) => {
        logLine(key, params.message);
        return true;
      },
      "window/showMessage": (_c, params: { type: number; message: string }) => {
        logLine(key, params.message);
        toast(params.type === 1 ? "danger" : params.type === 2 ? "warning" : "info", def.name, params.message);
        return true;
      },
      "$/progress": (_c, params: { token: string | number; value: { kind: string; title?: string; message?: string } }) => {
        const t = String(params.token);
        const cur = useLsp.getState().servers[key]?.progress ?? {};
        if (params.value.kind === "end") {
          const { [t]: _gone, ...rest } = cur;
          setServer(key, { progress: rest });
        } else {
          setServer(key, { progress: { ...cur, [t]: params.value.title ?? cur[t] ?? params.value.message ?? "Working" } });
        }
        return true;
      },
    },
    unhandledNotification: () => {},
  });
  const entry: Live = { client, workspace: null, docs: new Set(), handlers };
  live.set(key, entry);

  try {
    nativeId = await ipc.lspStart(def.command, def.args, root, (e) => {
      if (e.kind === "message") onServerMessage(key, e.message);
      else onServerExit(key, e.code, e.error);
    });
    setServer(key, { nativeId });
    client.connect(transport);
    entry.workspace = workspace;
    await client.initializing;
    if (live.get(key) !== entry) return;
    setServer(key, { status: "running" });
    syncAttachments();
  } catch (err) {
    const e = AppError.from(err);
    const message = typeof err === "object" && err && "message" in err ? String((err as { message: unknown }).message) : e.message;
    setServer(key, { status: "failed", error: message });
    teardown(key);
    if (nativeId !== null) void ipc.lspStop(nativeId).catch(() => {});
    toast("danger", `${def.name} did not start`, message);
  }
}

function onServerMessage(key: string, message: string): void {
  const entry = live.get(key);
  if (!entry) return;
  let value: { id?: number | string; method?: string; params?: unknown };
  try {
    value = JSON.parse(message);
  } catch {
    return;
  }
  if (value.id !== undefined && value.method) {
    void answerServerRequest(key, value.id, value.method, value.params);
    return;
  }
  for (const h of entry.handlers) h(message);
}

/** Requests from the server to the client. */
async function answerServerRequest(key: string, id: number | string, method: string, params: unknown): Promise<void> {
  const info = useLsp.getState().servers[key];
  const reply = (body: { result?: unknown; error?: { code: number; message: string } }) => {
    if (info?.nativeId != null) void ipc.lspSend(info.nativeId, JSON.stringify({ jsonrpc: "2.0", id, ...body })).catch(() => {});
  };
  switch (method) {
    case "workspace/configuration": {
      const items = (params as { items?: unknown[] })?.items ?? [];
      return reply({ result: items.map(() => null) });
    }
    case "client/registerCapability":
    case "client/unregisterCapability":
    case "window/workDoneProgress/create":
      return reply({ result: null });
    case "workspace/workspaceFolders":
      return reply({ result: info ? [{ uri: pathToUri(info.root), name: basename(info.root) }] : null });
    case "workspace/applyEdit": {
      const edit = (params as { edit: WorkspaceEdit; label?: string }).edit;
      const applied = await applyWorkspaceEdit(edit, (params as { label?: string }).label ?? `${info?.def.name ?? "Language server"} edit`);
      return reply({ result: { applied } });
    }
    case "window/showMessageRequest": {
      const p = params as { message: string; actions?: { title: string }[]; type: number };
      const actions = (p.actions ?? []).slice(0, 4);
      if (!actions.length) {
        toast("info", info?.def.name ?? "Language server", p.message);
        return reply({ result: null });
      }
      const choice = await ask({
        title: info?.def.name ?? "Language server",
        message: p.message,
        buttons: [...actions.map((a) => ({ value: a.title, label: a.title })), { value: "", label: "Dismiss", variant: "ghost" as const }],
        cancelValue: "",
      });
      return reply({ result: choice ? { title: choice } : null });
    }
    default:
      return reply({ error: { code: -32601, message: `${method} is not supported by Saras` } });
  }
}

function logLine(key: string, line: string): void {
  const cur = useLsp.getState().servers[key];
  if (!cur) return;
  const messages = [...cur.messages, line];
  if (messages.length > 500) messages.splice(0, messages.length - 500);
  setServer(key, { messages });
}

function onServerExit(key: string, code: number | null, error: string | null): void {
  const info = useLsp.getState().servers[key];
  const wasRunning = info && (info.status === "running" || info.status === "starting");
  const expected = stopping.has(key);
  stopping.delete(key);
  teardown(key);
  if (!info) return;
  if (expected) {
    setServer(key, { status: "stopped", nativeId: null, progress: {} });
    return;
  }
  const message = error ?? `exited with code ${code ?? "unknown"}`;
  setServer(key, { status: "failed", error: message, nativeId: null, progress: {} });
  if (wasRunning) toast("warning", `${info.def.name} stopped`, `${message}. Use "Language Server: Show Log" for details, or start it again from the status bar.`);
}

/** Forget a server's client and detach its documents. */
function teardown(key: string): void {
  const entry = live.get(key);
  if (!entry) return;
  live.delete(key);
  try {
    entry.client.disconnect();
  } catch {
    // Already disconnected.
  }
  for (const docId of entry.docs) {
    attachedTo.delete(docId);
    refreshLspExtension(docId);
    clearDocDiagnostics(docId);
  }
  useLsp.setState((s) => ({
    problems: Object.fromEntries(Object.entries(s.problems).filter(([, p]) => p.serverKey !== key)),
  }));
}

const stopping = new Set<string>();

export async function stopServer(key: string): Promise<void> {
  const info = useLsp.getState().servers[key];
  const entry = live.get(key);
  if (!info) return;
  stopping.add(key);
  if (entry && info.status === "running") {
    try {
      await Promise.race([entry.client.request("shutdown", null), new Promise((r) => setTimeout(r, 1500))]);
      entry.client.notification("exit", null);
    } catch {
      // Stopping anyway.
    }
  }
  teardown(key);
  if (info.nativeId !== null) await ipc.lspStop(info.nativeId).catch(() => {});
  setServer(key, { status: "stopped", nativeId: null, progress: {} });
}

export async function restartServer(key: string): Promise<void> {
  const info = useLsp.getState().servers[key];
  if (!info) return;
  await stopServer(key);
  await startServer(info.def, info.root);
}

export function stopAll(): void {
  for (const key of Object.keys(useLsp.getState().servers)) void stopServer(key);
}

export async function serverLog(key: string): Promise<string> {
  const info = useLsp.getState().servers[key];
  if (!info) return "";
  const stderr = info.nativeId !== null ? await ipc.lspLog(info.nativeId).catch(() => "") : "";
  return [
    `${info.def.name} (${info.def.command} ${info.def.args.join(" ")})`,
    `Folder: ${info.root}`,
    `Status: ${info.status}${info.error ? ` — ${info.error}` : ""}`,
    "",
    "── Messages ──",
    ...info.messages,
    "",
    "── Standard error ──",
    stderr || "(empty)",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Attaching documents

/** Open matching documents on running servers and close the ones that no
 *  longer match (closed, renamed, language changed). */
export function syncAttachments(): void {
  const docs = useDocs.getState().docs;
  const running = useLsp.getState().servers;
  // Detach.
  for (const [docId, key] of [...attachedTo]) {
    const doc = docs[docId];
    const want = doc && doc.status === "ready" ? serverForDoc(doc)?.key : undefined;
    const entry = live.get(key);
    const file = entry?.workspace?.fileOf(docId);
    if (want !== key || !entry || !file || (doc?.path && file.uri !== pathToUri(doc.path))) {
      attachedTo.delete(docId);
      if (entry && file) {
        entry.workspace!.files = entry.workspace!.files.filter((f) => f !== file);
        entry.docs.delete(docId);
        try {
          entry.client.didClose(file.uri);
        } catch {
          // Disconnected.
        }
      }
      refreshLspExtension(docId);
      clearDocDiagnostics(docId);
    }
  }
  // Attach.
  for (const doc of Object.values(docs)) {
    if (doc.status !== "ready" || !doc.path || attachedTo.has(doc.id) || !registry.has(doc.id)) continue;
    const target = serverForDoc(doc);
    if (!target) continue;
    const info = running[target.key];
    const entry = live.get(target.key);
    if (!info || info.status !== "running" || !entry?.workspace) {
      if (getSetting("lsp.autoStart") && (!info || info.status === "stopped")) void startServer(target.def, target.root);
      continue;
    }
    const text = registry.state(doc.id)!.doc;
    const file: SarasFile = {
      uri: pathToUri(doc.path),
      languageId: lspLanguageId(doc.languageId),
      version: 0,
      doc: text,
      docId: doc.id,
      pending: ChangeSet.empty(text.length),
      getView: (main?: EditorView) => (main && registry.displayedId() === doc.id ? main : viewOf(doc.id)),
    };
    entry.workspace.files.push(file);
    entry.docs.add(doc.id);
    attachedTo.set(doc.id, target.key);
    entry.client.didOpen(file);
    refreshLspExtension(doc.id);
    // Problems reported before the file was attached (e.g. workspace-wide).
    applyDocDiagnostics(doc.id);
  }
}

function extensionFor(docId: string) {
  const key = attachedTo.get(docId);
  const entry = key ? live.get(key) : undefined;
  const file = entry?.workspace?.fileOf(docId);
  if (!entry || !file) return [];
  return entry.client.plugin(file.uri, file.languageId);
}

function recordEdit(docId: string, changes: ChangeSet): void {
  const key = attachedTo.get(docId);
  if (key) live.get(key)?.workspace?.recordEdit(docId, changes);
}

/** The client a document is attached to. */
export function clientFor(docId: string): LSPClient | null {
  const key = attachedTo.get(docId);
  return key ? (live.get(key)?.client ?? null) : null;
}

export function attachedServer(docId: string): ServerInfo | null {
  const key = attachedTo.get(docId);
  return key ? (useLsp.getState().servers[key] ?? null) : null;
}

export function fileFor(docId: string): WorkspaceFile | null {
  const key = attachedTo.get(docId);
  return (key && live.get(key)?.workspace?.fileOf(docId)) || null;
}

// ---------------------------------------------------------------------------
// Diagnostics

function onDiagnostics(key: string, params: { uri: string; diagnostics: LspDiagnostic[] }): void {
  const path = uriToPath(params.uri, windows());
  useLsp.setState((s) => {
    const problems = { ...s.problems };
    if (params.diagnostics.length) problems[params.uri] = { uri: params.uri, path, serverKey: key, diagnostics: params.diagnostics };
    else delete problems[params.uri];
    return { problems };
  });
  const file = live.get(key)?.workspace?.getFile(params.uri);
  if (file) applyDocDiagnostics(file.docId);
}

const SEVERITY: Record<number, Diagnostic["severity"]> = { 1: "error", 2: "warning", 3: "info", 4: "hint" };

function applyDocDiagnostics(docId: string): void {
  const key = attachedTo.get(docId);
  const file = key ? live.get(key)?.workspace?.fileOf(docId) : undefined;
  const state = registry.state(docId);
  if (!file || !state) return;
  const entry = useLsp.getState().problems[file.uri];
  const doc = state.doc;
  // Positions refer to the last synchronised version; map them forward.
  const mapping = file.pending && file.pending.length === file.doc.length && file.pending.newLength === doc.length ? file.pending : null;
  const toOffset = (p: { line: number; character: number }) => {
    const base = file.doc;
    const lineNo = Math.min(base.lines, p.line + 1);
    const line = base.line(lineNo);
    const off = Math.min(line.to, line.from + p.character);
    const mapped = mapping ? mapping.mapPos(off) : off;
    return Math.min(doc.length, mapped);
  };
  const diagnostics: Diagnostic[] = (entry?.diagnostics ?? []).map((d) => {
    const from = toOffset(d.range.start);
    const to = Math.max(from, toOffset(d.range.end));
    return {
      from,
      to,
      severity: SEVERITY[d.severity ?? 1] ?? "error",
      message: d.message,
      source: d.source ? `${d.source}${d.code !== undefined ? ` (${d.code})` : ""}` : undefined,
    };
  });
  putDiagnostics(docId, diagnostics);
}

/** Set diagnostics in every instance (each may need the lint state added). */
function putDiagnostics(docId: string, diagnostics: Diagnostic[]): void {
  for (const g of registry.instanceGroups(docId)) {
    const st = registry.state(docId, g);
    if (st) registry.dispatch(docId, setDiagnostics(st, diagnostics), g);
  }
}

function clearDocDiagnostics(docId: string): void {
  if (registry.has(docId)) putDiagnostics(docId, []);
}

// ---------------------------------------------------------------------------
// Workspace edits (rename, code actions)

interface TextEdit {
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
  newText: string;
}

export interface WorkspaceEdit {
  changes?: Record<string, TextEdit[]>;
  documentChanges?: ({ textDocument: { uri: string }; edits: TextEdit[] } | { kind: string })[];
}

/** Apply edits to documents, opening files that are not open. Edited
 *  documents are left unsaved for the user to review. */
export async function applyWorkspaceEdit(edit: WorkspaceEdit, label: string): Promise<boolean> {
  const byUri = new Map<string, TextEdit[]>();
  for (const [uri, edits] of Object.entries(edit.changes ?? {})) byUri.set(uri, edits);
  for (const dc of edit.documentChanges ?? []) {
    if ("kind" in dc) {
      toast("warning", "Some changes were not applied", `${label} also creates, renames or deletes files, which Saras does not do automatically.`);
      continue;
    }
    byUri.set(dc.textDocument.uri, [...(byUri.get(dc.textDocument.uri) ?? []), ...dc.edits]);
  }
  let files = 0;
  for (const [uri, edits] of byUri) {
    if (!edits.length) continue;
    const path = uriToPath(uri, windows());
    if (!path) continue;
    const id = await openFile(path, { activate: false });
    if (!id || !(await waitReady(id))) {
      toast("danger", `Could not apply ${label}`, `${path} could not be opened.`);
      return false;
    }
    const doc = registry.state(id)!.doc;
    // Positions refer to what the server last saw; map them over edits
    // made since.
    const synced = attachedTo.has(id) ? (fileFor(id) as SarasFile | null) : null;
    const mapping = synced?.pending && synced.pending.length === synced.doc.length && synced.pending.newLength === doc.length ? synced.pending : null;
    const base = mapping ? synced!.doc : doc;
    const pos = (p: { line: number; character: number }, assoc: number) => {
      const line = base.line(Math.min(base.lines, p.line + 1));
      const off = Math.min(line.to, line.from + p.character);
      return mapping ? mapping.mapPos(off, assoc) : off;
    };
    const changes = edits
      .map((e) => ({ from: pos(e.range.start, 1), to: pos(e.range.end, -1), insert: e.newText }))
      .map((c) => (c.to < c.from ? { ...c, to: c.from } : c))
      .sort((a, b) => a.from - b.from);
    registry.dispatch(id, { changes, userEvent: "lsp.edit" });
    files++;
  }
  if (files > 1) toast("info", `${label}: ${files} files changed`, "The changes are not saved yet. Review them, then save.");
  return true;
}

async function waitReady(id: string, timeout = 5000): Promise<boolean> {
  const start = performance.now();
  while (performance.now() - start < timeout) {
    const d = getDoc(id);
    if (d?.status === "ready" && registry.has(id)) return true;
    if (!d || d.status === "error" || d.status === "viewer") return false;
    await new Promise((r) => setTimeout(r, 30));
  }
  return false;
}

// ---------------------------------------------------------------------------
// Wiring

let installed = false;

export function installLsp(): void {
  if (installed) return;
  installed = true;
  reloadConfig();
  setLspProviders(extensionFor, recordEdit);
  let docsSig = "";
  useDocs.subscribe((s) => {
    const sig = Object.values(s.docs)
      .map((d) => `${d.id}:${d.status}:${d.path}:${d.languageId}`)
      .join("|");
    if (sig !== docsSig) {
      docsSig = sig;
      syncAttachments();
    }
  });
  let resolvedCount = 0;
  useLsp.subscribe((s) => {
    const n = Object.keys(s.resolved).length;
    if (n !== resolvedCount) {
      resolvedCount = n;
      syncAttachments();
    }
  });
  let root = useWorkspace.getState().root;
  useWorkspace.subscribe((s) => {
    if (s.root !== root) {
      root = s.root;
      // Servers belong to a folder.
      for (const [key, info] of Object.entries(useLsp.getState().servers)) {
        if (info.root !== root && (info.status === "running" || info.status === "starting")) void stopServer(key);
      }
      syncAttachments();
    }
  });
  let cfg = `${getSetting("lsp.servers")}|${getSetting("lsp.enabled")}|${getSetting("lsp.autoStart")}`;
  useSettings.subscribe(() => {
    const next = `${getSetting("lsp.servers")}|${getSetting("lsp.enabled")}|${getSetting("lsp.autoStart")}`;
    if (next === cfg) return;
    cfg = next;
    reloadConfig();
    useLsp.setState({ resolved: {} });
    if (!getSetting("lsp.enabled")) stopAll();
    syncAttachments();
  });
}

// ---------------------------------------------------------------------------
// Queries for the UI

/** What language-server support the given document has, for the status bar
 *  and commands. */
export type DocLspState =
  | { kind: "off"; reason: string }
  | { kind: "resolving" }
  | { kind: "missing"; language: string; defs: ServerDef[] }
  | { kind: "available"; def: ServerDef; root: string; key: string; info: ServerInfo | null };

export function docLspState(doc: DocMeta | undefined): DocLspState {
  if (!getSetting("lsp.enabled")) return { kind: "off", reason: "Language servers are turned off in Settings (lsp.enabled)." };
  if (!doc || doc.status !== "ready") return { kind: "off", reason: "The active editor is not a text document." };
  if (!doc.path) return { kind: "off", reason: "Save the file inside the open folder to use a language server." };
  if (!rootFor(doc)) return { kind: "off", reason: "Language servers run for files inside the open folder. Open the file's project folder first." };
  const choices = choicesFor(doc.languageId);
  if (!choices.length) return { kind: "off", reason: `No language server is configured for ${doc.languageId}. Add one in Settings (lsp.servers).` };
  const { resolved } = useLsp.getState();
  if (choices.some((c) => !(c.def.command in resolved))) return { kind: "resolving" };
  const target = serverForDoc(doc);
  if (!target) return { kind: "missing", language: doc.languageId, defs: choices.map((c) => c.def) };
  return { ...target, kind: "available", info: useLsp.getState().servers[target.key] ?? null };
}

export interface SymbolHit {
  name: string;
  kind: number;
  container: string;
  uri: string;
  path: string | null;
  range: LspRange | null;
  server: string;
}

type LspRange = { start: { line: number; character: number }; end: { line: number; character: number } };

/** Ask every running server that supports it for workspace symbols. */
export async function workspaceSymbols(query: string): Promise<{ hits: SymbolHit[]; servers: number }> {
  const out: SymbolHit[] = [];
  let servers = 0;
  await Promise.all(
    [...live.entries()].map(async ([key, entry]) => {
      const info = useLsp.getState().servers[key];
      if (info?.status !== "running" || !entry.client.serverCapabilities?.workspaceSymbolProvider) return;
      servers++;
      try {
        entry.client.sync();
        const res = await entry.client.request<{ query: string }, Array<{ name: string; kind: number; containerName?: string; location: { uri: string; range?: LspRange } }> | null>(
          "workspace/symbol",
          { query },
        );
        for (const r of res ?? []) {
          out.push({
            name: r.name,
            kind: r.kind,
            container: r.containerName ?? "",
            uri: r.location.uri,
            path: uriToPath(r.location.uri, windows()),
            range: r.location.range ?? null,
            server: info.def.name,
          });
        }
      } catch (err) {
        console.warn("[lsp] workspace/symbol failed", err);
      }
    }),
  );
  return { hits: out.slice(0, 2000), servers };
}

/** Open a file and select a range in it (LSP positions). */
export async function openLocation(path: string, range: LspRange | null): Promise<void> {
  const id = await openFile(path);
  if (!id || !range) return;
  const view = await waitForView(id);
  if (!view) return;
  const doc = view.state.doc;
  const pos = (p: { line: number; character: number }) => {
    const line = doc.line(Math.min(doc.lines, p.line + 1));
    return Math.min(line.to, line.from + p.character);
  };
  const anchor = pos(range.start);
  view.dispatch({ selection: { anchor }, scrollIntoView: true });
  view.focus();
}

export function problemCounts(problems: Record<string, ProblemEntry>): { errors: number; warnings: number; other: number } {
  let errors = 0,
    warnings = 0,
    other = 0;
  for (const p of Object.values(problems)) {
    for (const d of p.diagnostics) {
      const sev = d.severity ?? 1;
      if (sev === 1) errors++;
      else if (sev === 2) warnings++;
      else other++;
    }
  }
  return { errors, warnings, other };
}

/** Whether the document's server can format it (or a range of it). */
export function canLspFormat(docId: string, range: boolean): boolean {
  const caps = clientFor(docId)?.serverCapabilities;
  if (!caps || attachedServer(docId)?.status !== "running") return false;
  return range ? !!caps.documentRangeFormattingProvider : !!caps.documentFormattingProvider;
}

/** Formatting edits from the language server, as offsets into the
 *  document's current text; null when the server cannot format it. */
export async function lspFormattingEdits(
  docId: string,
  opts: { tabSize: number; insertSpaces: boolean; range?: { from: number; to: number } },
): Promise<{ from: number; to: number; insert: string }[] | null> {
  const client = clientFor(docId);
  if (!client || !canLspFormat(docId, !!opts.range)) return null;
  client.sync();
  const file = fileFor(docId) as SarasFile | null;
  if (!file) return null;
  const doc = file.doc;
  const toPos = (off: number) => {
    const line = doc.lineAt(off);
    return { line: line.number - 1, character: off - line.from };
  };
  const options = { tabSize: opts.tabSize, insertSpaces: opts.insertSpaces, trimTrailingWhitespace: true, insertFinalNewline: true };
  const textDocument = { uri: file.uri };
  const edits = opts.range
    ? await client.request<unknown, TextEdit[] | null>("textDocument/rangeFormatting", {
        textDocument,
        options,
        range: { start: toPos(opts.range.from), end: toPos(opts.range.to) },
      })
    : await client.request<unknown, TextEdit[] | null>("textDocument/formatting", { textDocument, options });
  // The server answered for the text it was sent; edits made since then
  // would make these offsets wrong.
  if (registry.state(docId)?.doc !== doc) throw new Error("The document changed while it was being formatted.");
  const pos = (p: { line: number; character: number }) => {
    const line = doc.line(Math.min(doc.lines, p.line + 1));
    return Math.min(line.to, line.from + p.character);
  };
  return (edits ?? []).map((e) => ({ from: pos(e.range.start), to: pos(e.range.end), insert: e.newText }));
}
