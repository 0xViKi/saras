/**
 * User keybindings: entries appended after the active profile's defaults,
 * so they take precedence. An entry whose command starts with "-" removes
 * a default binding of that key for that command (VS Code's convention).
 * Stored in the local database apart from settings.
 */
import { create } from "zustand";
import { isValidBinding, type Keybinding } from "@saras/keybindings";
import { ipc } from "../ipc/client";
import { debounce } from "../lib/timing";
import { platform } from "../lib/platform";

export const KEYBINDINGS_VERSION = 1;
const MAX_BINDINGS = 2000;

interface KeybindingsState {
  user: Keybinding[];
}

export const useKeybindings = create<KeybindingsState>(() => ({ user: [] }));

const persist = debounce((user: Keybinding[]) => {
  ipc.putSettings("keybindings", { version: KEYBINDINGS_VERSION, bindings: user }).catch((err) => {
    console.error("Failed to save keybindings", err);
  });
}, 300);

export interface ParsedBindings {
  bindings: Keybinding[];
  /** Human-readable reasons for entries that were dropped. */
  rejected: string[];
}

/** Validate keybindings from storage or an imported file: either an array
 *  of entries (VS Code's keybindings.json shape) or `{ bindings: [...] }`. */
export function parseKeybindings(raw: unknown): ParsedBindings {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { bindings?: unknown }).bindings)
      ? (raw as { bindings: unknown[] }).bindings
      : null;
  if (!list) return { bindings: [], rejected: raw == null ? [] : ["the file is not a list of keybindings"] };
  const bindings: Keybinding[] = [];
  const rejected: string[] = [];
  for (const [i, item] of list.slice(0, MAX_BINDINGS).entries()) {
    const e = item as Partial<Record<"key" | "command" | "when", unknown>> | null;
    if (!e || typeof e.key !== "string" || typeof e.command !== "string" || (e.when !== undefined && typeof e.when !== "string")) {
      rejected.push(`entry ${i + 1}: needs "key" and "command" strings`);
      continue;
    }
    if (e.key.length > 100 || e.command.length > 200 || (typeof e.when === "string" && e.when.length > 500)) {
      rejected.push(`entry ${i + 1}: too long`);
      continue;
    }
    if (!isValidBinding(e.key, platform())) {
      rejected.push(`entry ${i + 1}: "${e.key}" is not a valid key`);
      continue;
    }
    bindings.push(e.when ? { key: e.key, command: e.command, when: e.when } : { key: e.key, command: e.command });
  }
  if (list.length > MAX_BINDINGS) rejected.push(`only the first ${MAX_BINDINGS} entries were kept`);
  return { bindings, rejected };
}

/** Load stored keybindings. Returns problems to report. */
export function initKeybindings(raw: unknown): string[] {
  const { bindings, rejected } = parseKeybindings(raw);
  useKeybindings.setState({ user: bindings });
  return rejected;
}

export function setUserBindings(user: Keybinding[]): void {
  useKeybindings.setState({ user });
  persist(user);
}

export function flushKeybindings(): void {
  persist.flush();
}
