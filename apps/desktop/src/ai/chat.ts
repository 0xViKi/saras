/**
 * Conversations with the AI assistant: sending, streaming, cancelling and
 * history. Before the first message to a provider that is not on this
 * computer, the user is asked to agree to sending data to its origin.
 */
import { create } from "zustand";
import type { AiErrorKind, Usage } from "@saras/shared-types";
import { ipc } from "../ipc/client";
import { getSetting } from "../settings/store";
import { ask, reportError } from "../state/ui";
import { activeProvider, endpointOf, isLocal, KIND_LABELS, needsKey, originOf, recordConsent, refreshKeyStatus, toConfig, useAiConfig, type AiProvider } from "./config";
import { contextBytes, type ContextItem } from "./context";
import { buildMessages, estimateTokens, type Turn } from "./prompt";

const SCOPE = "ai-chats";
const MAX_CONVERSATIONS = 30;
/** Stored history is trimmed to stay under the settings size limit. */
const MAX_STORED_BYTES = 900 * 1024;

export interface AppliedEdit {
  docId: string;
  before: string;
  after: string;
  reverted: boolean;
}

export interface AiMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  context: ContextItem[];
  status: "streaming" | "done" | "cancelled" | "error";
  error?: { kind: AiErrorKind | "app"; message: string };
  provider?: string;
  model?: string;
  usage?: Usage | null;
  /** Edits applied from this answer, by code block index. */
  applied?: Record<number, AppliedEdit>;
}

export interface Conversation {
  id: string;
  title: string;
  updated: number;
  messages: AiMessage[];
}

interface ChatState {
  conversations: Conversation[];
  currentId: string | null;
  draft: { text: string; context: ContextItem[] };
  running: { requestId: number; convId: string; msgId: string } | null;
  /** Which pane the sidebar shows. */
  view: "chat" | "history" | "providers";
}

export const useChat = create<ChatState>(() => ({
  conversations: [],
  currentId: null,
  draft: { text: "", context: [] },
  running: null,
  view: "chat",
}));

let seq = 0;
const newId = (p: string) => `${p}-${Date.now().toString(36)}-${++seq}`;

export function currentConversation(): Conversation | null {
  const { conversations, currentId } = useChat.getState();
  return conversations.find((c) => c.id === currentId) ?? null;
}

export function setDraftText(text: string): void {
  useChat.setState((s) => ({ draft: { ...s.draft, text } }));
}

export function addContext(item: ContextItem): void {
  useChat.setState((s) => ({ draft: { ...s.draft, context: [...s.draft.context.filter((c) => !(c.kind === item.kind && c.label === item.label)), item] } }));
}

export function removeContext(id: string): void {
  useChat.setState((s) => ({ draft: { ...s.draft, context: s.draft.context.filter((c) => c.id !== id) } }));
}

export function clearContext(): void {
  useChat.setState((s) => ({ draft: { ...s.draft, context: [] } }));
}

export function newConversation(): void {
  if (useChat.getState().running) return;
  useChat.setState({ currentId: null, view: "chat" });
}

export function openConversation(id: string): void {
  useChat.setState({ currentId: id, view: "chat" });
}

export function deleteConversation(id: string): void {
  useChat.setState((s) => ({
    conversations: s.conversations.filter((c) => c.id !== id),
    currentId: s.currentId === id ? null : s.currentId,
  }));
  persist();
}

export function clearHistory(): void {
  useChat.setState({ conversations: [], currentId: null });
  persist();
}

function patchMessage(convId: string, msgId: string, patch: (m: AiMessage) => AiMessage): void {
  useChat.setState((s) => ({
    conversations: s.conversations.map((c) => (c.id === convId ? { ...c, updated: Date.now(), messages: c.messages.map((m) => (m.id === msgId ? patch(m) : m)) } : c)),
  }));
}

export function recordApplied(convId: string, msgId: string, block: number, edit: AppliedEdit): void {
  patchMessage(convId, msgId, (m) => ({ ...m, applied: { ...(m.applied ?? {}), [block]: edit } }));
  persist();
}

/** Ask before the first data goes to a provider's origin. */
async function consent(p: AiProvider, items: ContextItem[], text: string): Promise<boolean> {
  if (isLocal(p)) return true;
  const origin = originOf(endpointOf(p));
  if (!origin) return true; // The native side rejects the endpoint.
  if (p.consentedOrigin === origin) return true;
  const kb = Math.ceil((contextBytes(items) + text.length) / 1024);
  const choice = await ask({
    title: `Send to ${p.name}?`,
    message: `Saras will send your message${items.length ? ` and ${items.length} attached item${items.length === 1 ? "" : "s"}` : ""} (about ${kb} KB) to ${origin} (${KIND_LABELS[p.kind]}).`,
    detail: "Only what you write and the context you attach is sent, and only when you press Send. You will not be asked again for this provider unless its endpoint changes.",
    buttons: [
      { value: "send", label: "Send", variant: "primary" },
      { value: "cancel", label: "Cancel", variant: "ghost" },
    ],
    cancelValue: "cancel",
  });
  if (choice !== "send") return false;
  recordConsent(p.id, origin);
  return true;
}

let requestSeq = 0;
/** Deltas are batched into the store at this interval. */
const FLUSH_MS = 40;

export async function send(): Promise<void> {
  const state = useChat.getState();
  if (state.running) return;
  const text = state.draft.text.trim();
  const context = state.draft.context;
  if (!text) return;
  const provider = activeProvider();
  if (!provider) {
    useChat.setState({ view: "providers" });
    return;
  }
  if (!provider.model.trim()) {
    useChat.setState({ view: "providers" });
    reportError("Choose a model first", new Error(`${provider.name} has no model selected.`));
    return;
  }
  if (needsKey(provider.kind)) {
    const st = useAiConfig.getState().keys[provider.id] ?? (await refreshKeyStatus(provider.id));
    if (!st?.location) {
      useChat.setState({ view: "providers" });
      reportError("No API key", new Error(`Enter an API key for ${provider.name}.`));
      return;
    }
  }
  if (!(await consent(provider, context, text))) return;

  let conv = currentConversation();
  if (!conv) {
    conv = { id: newId("chat"), title: text.split("\n")[0]!.slice(0, 80), updated: Date.now(), messages: [] };
    const created = conv;
    useChat.setState((s) => ({ conversations: [created, ...s.conversations].slice(0, MAX_CONVERSATIONS), currentId: created.id }));
  }
  const user: AiMessage = { id: newId("m"), role: "user", text, context, status: "done" };
  const answer: AiMessage = { id: newId("m"), role: "assistant", text: "", context: [], status: "streaming", provider: provider.name, model: provider.model };
  const turns: Turn[] = [...conv.messages, user]
    .filter((m) => m.role === "user" || m.status === "done")
    .map((m) => ({ role: m.role, text: m.text, context: m.context }));
  const messages = buildMessages(turns, getSetting("ai.instructions"));
  const convId = conv.id;
  useChat.setState((s) => ({
    conversations: s.conversations.map((c) => (c.id === convId ? { ...c, updated: Date.now(), messages: [...c.messages, user, answer] } : c)),
    draft: { text: "", context: [] },
  }));
  const requestId = ++requestSeq;
  useChat.setState({ running: { requestId, convId, msgId: answer.id } });

  let pending = "";
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    if (!pending) return;
    const add = pending;
    pending = "";
    patchMessage(convId, answer.id, (m) => ({ ...m, text: m.text + add }));
  };
  try {
    console.info(`AI request to ${provider.name}: ${messages.length} messages, ~${estimateTokens(messages)} tokens`);
    const reply = await ipc.aiChat(provider.id, toConfig(provider), messages, requestId, (e) => {
      pending += e.text;
      if (!timer) timer = setTimeout(flush, FLUSH_MS);
    });
    if (timer) clearTimeout(timer);
    flush();
    if (reply.status === "done") {
      const o = reply.outcome;
      patchMessage(convId, answer.id, (m) => ({
        ...m,
        // The streamed text is authoritative; the outcome repeats it.
        text: m.text || o.text,
        status: o.cancelled ? "cancelled" : "done",
        usage: o.usage,
      }));
    } else {
      patchMessage(convId, answer.id, (m) => ({ ...m, status: "error", error: { kind: reply.error.kind, message: reply.error.message } }));
    }
  } catch (e) {
    if (timer) clearTimeout(timer);
    flush();
    patchMessage(convId, answer.id, (m) => ({ ...m, status: "error", error: { kind: "app", message: e instanceof Error ? e.message : String(e) } }));
  } finally {
    useChat.setState({ running: null });
    persist();
  }
}

export function cancel(): void {
  const r = useChat.getState().running;
  if (r) void ipc.aiCancel(r.requestId).catch(() => {});
}

/** Run the last user message again. */
export function retry(): void {
  const conv = currentConversation();
  if (!conv || useChat.getState().running) return;
  const lastUser = [...conv.messages].reverse().find((m) => m.role === "user");
  if (!lastUser) return;
  const idx = conv.messages.lastIndexOf(lastUser);
  useChat.setState((s) => ({
    conversations: s.conversations.map((c) => (c.id === conv.id ? { ...c, messages: c.messages.slice(0, idx) } : c)),
    draft: { text: lastUser.text, context: lastUser.context },
  }));
  void send();
}

// ---- History ----------------------------------------------------------

export async function loadHistory(): Promise<void> {
  try {
    const raw = await ipc.getSettings(SCOPE);
    const list = Array.isArray(raw?.conversations) ? (raw.conversations as Conversation[]) : [];
    const valid = list.filter((c) => c && typeof c.id === "string" && Array.isArray(c.messages)).map((c) => ({
      ...c,
      messages: c.messages.map((m) => (m.status === "streaming" ? { ...m, status: "cancelled" as const } : m)),
    }));
    useChat.setState({ conversations: valid });
  } catch (e) {
    reportError("Could not load AI history", e);
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
export function persist(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    let list = useChat.getState().conversations.filter((c) => c.messages.length);
    const enc = new TextEncoder();
    while (list.length && enc.encode(JSON.stringify(list)).length > MAX_STORED_BYTES) list = list.slice(0, -1);
    void ipc.putSettings(SCOPE, { conversations: list }).catch((e) => reportError("Could not save AI history", e));
  }, 500);
}
