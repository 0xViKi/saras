/**
 * User snippets: kept in the local store (scope "snippets") and offered in
 * completion alongside the language's built-in snippets.
 */
import { create } from "zustand";
import { ipc } from "../ipc/client";
import { reportError } from "../state/ui";

export interface UserSnippet {
  id: string;
  /** Saras language name, or "*" for every language. */
  language: string;
  /** What you type to get it. */
  prefix: string;
  description: string;
  /** CodeMirror template: ${1:name}, ${name}, ${} for the final cursor. */
  body: string;
}

const SCOPE = "snippets";

export const useSnippets = create<{ snippets: UserSnippet[]; loaded: boolean }>(() => ({ snippets: [], loaded: false }));

export async function loadSnippets(): Promise<void> {
  try {
    const raw = await ipc.getSettings(SCOPE);
    const list = Array.isArray(raw?.snippets) ? (raw.snippets as unknown[]) : [];
    useSnippets.setState({ snippets: list.map(validate).filter((s): s is UserSnippet => s !== null), loaded: true });
  } catch (e) {
    useSnippets.setState({ loaded: true });
    reportError("Could not load snippets", e);
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;

function persist(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    void ipc.putSettings(SCOPE, { snippets: useSnippets.getState().snippets }).catch((e) => reportError("Could not save snippets", e));
  }, 300);
}

export function validate(v: unknown): UserSnippet | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  const str = (k: string, max: number) => (typeof o[k] === "string" ? (o[k] as string).slice(0, max) : "");
  const prefix = str("prefix", 100).trim();
  const body = str("body", 100_000);
  if (!prefix || !body) return null;
  return { id: str("id", 64) || crypto.randomUUID(), language: str("language", 100) || "*", prefix, description: str("description", 500), body };
}

export function upsertSnippet(s: UserSnippet): void {
  useSnippets.setState((st) => ({ snippets: st.snippets.some((x) => x.id === s.id) ? st.snippets.map((x) => (x.id === s.id ? s : x)) : [...st.snippets, s] }));
  persist();
}

export function deleteSnippet(id: string): void {
  useSnippets.setState((st) => ({ snippets: st.snippets.filter((x) => x.id !== id) }));
  persist();
}

export function snippetsForLanguage(language: string): UserSnippet[] {
  return useSnippets.getState().snippets.filter((s) => s.language === "*" || s.language === language);
}

/** VS Code snippet bodies ($1, ${1:x}, $0) to CodeMirror templates. */
export function fromVsCodeBody(body: string | string[]): string {
  const text = Array.isArray(body) ? body.join("\n") : body;
  return text
    .replace(/\$\{0\}|\$0(?!\d)/g, "${}")
    .replace(/\$(\d+)(?!\d)/g, "${$1}")
    .replace(/\$\{(\d+)\|([^|}]*)\|\}/g, (_m, n: string, choices: string) => `\${${n}:${choices.split(",")[0] ?? ""}}`);
}

/** Import VS Code-style snippet JSON ({ name: { prefix, body, description } })
 *  or Saras's own export ({ snippets: [...] }). Returns how many were added. */
export function importSnippets(json: string, language: string): number {
  const data = JSON.parse(json) as unknown;
  const added: UserSnippet[] = [];
  if (data && typeof data === "object" && Array.isArray((data as { snippets?: unknown }).snippets)) {
    for (const s of (data as { snippets: unknown[] }).snippets) {
      const v = validate({ ...(s as object), id: crypto.randomUUID() });
      if (v) added.push(v);
    }
  } else if (data && typeof data === "object") {
    for (const [name, raw] of Object.entries(data as Record<string, unknown>)) {
      const r = raw as { prefix?: unknown; body?: unknown; description?: unknown };
      const prefixes = Array.isArray(r.prefix) ? r.prefix : [r.prefix];
      for (const prefix of prefixes) {
        if (typeof prefix !== "string" || (typeof r.body !== "string" && !Array.isArray(r.body))) continue;
        const v = validate({ prefix, body: fromVsCodeBody(r.body as string | string[]), description: typeof r.description === "string" ? r.description : name, language });
        if (v) added.push(v);
      }
    }
  }
  if (!added.length) throw new Error("No snippets found. Expected VS Code snippet JSON or a Saras snippet export.");
  useSnippets.setState((st) => ({ snippets: [...st.snippets, ...added] }));
  persist();
  return added.length;
}

export function exportSnippets(): string {
  return JSON.stringify({ snippets: useSnippets.getState().snippets.map(({ id: _id, ...rest }) => rest) }, null, 2) + "\n";
}
