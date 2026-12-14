/**
 * AI provider configuration: endpoints, models and options. Keys are not
 * here: they live in the OS credential store and are only used natively
 * (see `commands/ai.rs`). This store is persisted in Saras's database
 * under its own scope, never in workspace settings.
 */
import { create } from "zustand";
import type { KeyStatus, ProviderConfig, ProviderKind } from "@saras/shared-types";
import { ipc } from "../ipc/client";
import { reportError } from "../state/ui";

const SCOPE = "ai-config";

export interface AiProvider {
  /** Stable id; also names the key in the credential store. */
  id: string;
  name: string;
  kind: ProviderKind;
  /** Empty for the kind's default endpoint. */
  endpoint: string;
  model: string;
  temperature: number | null;
  maxTokens: number | null;
  timeoutSecs: number;
  stream: boolean;
  /** Origin the user agreed to send data to (asked once per origin). */
  consentedOrigin: string | null;
}

export const KIND_LABELS: Record<ProviderKind, string> = {
  openAi: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Google Gemini",
  ollama: "Ollama (local)",
  openAiCompatible: "OpenAI-compatible",
};

export const DEFAULT_ENDPOINTS: Record<ProviderKind, string> = {
  openAi: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
  gemini: "https://generativelanguage.googleapis.com",
  ollama: "http://localhost:11434",
  openAiCompatible: "http://localhost:1234/v1",
};

/** Kinds that need an API key. OpenAI-compatible servers may or may not. */
export function needsKey(kind: ProviderKind): boolean {
  return kind === "openAi" || kind === "anthropic" || kind === "gemini";
}

export function endpointOf(p: Pick<AiProvider, "kind" | "endpoint">): string {
  return (p.endpoint.trim() || DEFAULT_ENDPOINTS[p.kind]).replace(/\/+$/, "");
}

/** `scheme://host[:port]`, as the native side computes it. */
export function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return `${u.protocol}//${u.host}`.toLowerCase();
  } catch {
    return null;
  }
}

/** Whether requests stay on this computer (no consent needed). */
export function isLocal(p: Pick<AiProvider, "kind" | "endpoint">): boolean {
  try {
    const host = new URL(endpointOf(p)).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

export function toConfig(p: AiProvider): ProviderConfig {
  return {
    kind: p.kind,
    endpoint: endpointOf(p),
    model: p.model.trim(),
    temperature: p.temperature,
    maxTokens: p.maxTokens,
    timeoutSecs: p.timeoutSecs,
    stream: p.stream,
  };
}

export function newProvider(kind: ProviderKind, existing: AiProvider[]): AiProvider {
  const base = kind.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  let id = base;
  for (let i = 2; existing.some((p) => p.id === id); i++) id = `${base}-${i}`;
  return {
    id,
    name: KIND_LABELS[kind],
    kind,
    endpoint: "",
    model: "",
    temperature: null,
    maxTokens: null,
    timeoutSecs: 120,
    stream: true,
    consentedOrigin: null,
  };
}

interface AiConfigState {
  loaded: boolean;
  providers: AiProvider[];
  activeId: string | null;
  /** Key status per provider id (never the key). */
  keys: Record<string, KeyStatus>;
  keychain: { available: boolean; message: string | null } | null;
}

export const useAiConfig = create<AiConfigState>(() => ({ loaded: false, providers: [], activeId: null, keys: {}, keychain: null }));

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const KINDS: ProviderKind[] = ["openAi", "anthropic", "gemini", "ollama", "openAiCompatible"];

function validate(raw: unknown): AiProvider | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !ID_RE.test(r.id) || !KINDS.includes(r.kind as ProviderKind)) return null;
  const num = (v: unknown, min: number, max: number) => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : null);
  return {
    id: r.id,
    name: typeof r.name === "string" && r.name.trim() ? r.name.slice(0, 80) : KIND_LABELS[r.kind as ProviderKind],
    kind: r.kind as ProviderKind,
    endpoint: typeof r.endpoint === "string" ? r.endpoint.slice(0, 500) : "",
    model: typeof r.model === "string" ? r.model.slice(0, 200) : "",
    temperature: num(r.temperature, 0, 2),
    maxTokens: num(r.maxTokens, 1, 1_000_000),
    timeoutSecs: num(r.timeoutSecs, 5, 3600) ?? 120,
    stream: r.stream !== false,
    consentedOrigin: typeof r.consentedOrigin === "string" ? r.consentedOrigin : null,
  };
}

export async function loadAiConfig(): Promise<void> {
  try {
    const raw = await ipc.getSettings(SCOPE);
    const list = Array.isArray(raw?.providers) ? raw.providers.map(validate).filter((p): p is AiProvider => p !== null) : [];
    const activeId = typeof raw?.activeId === "string" && list.some((p) => p.id === raw.activeId) ? raw.activeId : (list[0]?.id ?? null);
    useAiConfig.setState({ providers: list, activeId, loaded: true });
  } catch (e) {
    useAiConfig.setState({ loaded: true });
    reportError("Could not load AI settings", e);
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function persist(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const { providers, activeId } = useAiConfig.getState();
    void ipc.putSettings(SCOPE, { providers, activeId }).catch((e) => reportError("Could not save AI settings", e));
  }, 200);
}

export function activeProvider(): AiProvider | null {
  const { providers, activeId } = useAiConfig.getState();
  return providers.find((p) => p.id === activeId) ?? null;
}

export function upsertProvider(p: AiProvider): void {
  useAiConfig.setState((s) => {
    const exists = s.providers.some((x) => x.id === p.id);
    const prev = s.providers.find((x) => x.id === p.id);
    // Changing where data goes needs consent again.
    const next = prev && originOf(endpointOf(prev)) !== originOf(endpointOf(p)) ? { ...p, consentedOrigin: null } : p;
    return {
      providers: exists ? s.providers.map((x) => (x.id === p.id ? next : x)) : [...s.providers, next],
      activeId: s.activeId ?? p.id,
    };
  });
  persist();
}

export async function removeProvider(id: string): Promise<void> {
  useAiConfig.setState((s) => {
    const providers = s.providers.filter((p) => p.id !== id);
    return { providers, activeId: s.activeId === id ? (providers[0]?.id ?? null) : s.activeId };
  });
  persist();
  try {
    await ipc.aiDeleteKey(id);
  } catch (e) {
    reportError("Could not delete the API key", e);
  }
}

export function setActiveProvider(id: string): void {
  useAiConfig.setState({ activeId: id });
  persist();
}

export function recordConsent(id: string, origin: string): void {
  useAiConfig.setState((s) => ({ providers: s.providers.map((p) => (p.id === id ? { ...p, consentedOrigin: origin } : p)) }));
  persist();
}

export async function refreshKeyStatus(id: string): Promise<KeyStatus | null> {
  try {
    const st = await ipc.aiKeyStatus(id);
    useAiConfig.setState((s) => ({ keys: { ...s.keys, [id]: st } }));
    return st;
  } catch (e) {
    reportError("Could not read the API key status", e);
    return null;
  }
}

export async function refreshKeychain(): Promise<void> {
  try {
    const st = await ipc.aiKeychainStatus();
    useAiConfig.setState({ keychain: { available: st.available, message: st.message } });
  } catch (e) {
    useAiConfig.setState({ keychain: { available: false, message: e instanceof Error ? e.message : String(e) } });
  }
}
