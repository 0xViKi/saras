/**
 * Settings in two scopes: user (global) and workspace (per folder). The
 * effective value is the workspace override if there is one, else the user
 * value. Workspace overrides are kept in the local database keyed by the
 * folder path, not in a file inside the folder, so opening a repository
 * cannot change Saras's behaviour on its own.
 */
import { create } from "zustand";
import { ipc } from "../ipc/client";
import { debounce } from "../lib/timing";
import {
  DEFAULT_SETTINGS,
  diffFromDefaults,
  settingDef,
  coerceSetting,
  validateSettings,
  isApplicationScoped,
  type SettingKey,
  type Settings,
} from "./schema";

export type SettingsScope = "user" | "workspace";

interface SettingsState {
  /** Effective values: user values with workspace overrides applied. */
  settings: Settings;
  user: Settings;
  /** Overrides for the open folder. */
  workspace: Partial<Settings>;
  workspaceRoot: string | null;
  loaded: boolean;
}

export const useSettings = create<SettingsState>(() => ({
  settings: DEFAULT_SETTINGS,
  user: DEFAULT_SETTINGS,
  workspace: {},
  workspaceRoot: null,
  loaded: false,
}));

const workspaceScope = (root: string) => `workspace:${root}`;

const persistUser = debounce((settings: Settings) => {
  ipc.putSettings("global", diffFromDefaults(settings)).catch((err) => {
    console.error("Failed to save settings", err);
  });
}, 300);

const persistWorkspace = debounce((root: string, overrides: Partial<Settings>) => {
  ipc.putSettings(workspaceScope(root), overrides as Record<string, unknown>).catch((err) => {
    console.error("Failed to save workspace settings", err);
  });
}, 300);

function update(patch: Partial<Pick<SettingsState, "user" | "workspace" | "workspaceRoot">>): void {
  const s = { ...useSettings.getState(), ...patch };
  useSettings.setState({ ...patch, settings: { ...s.user, ...s.workspace } as Settings });
}

/** Load settings from the bootstrap payload. Returns keys that were invalid. */
export function initSettings(raw: unknown): string[] {
  const { settings, rejected } = validateSettings(raw);
  useSettings.setState({ loaded: true });
  update({ user: settings });
  return rejected;
}

/** Validate stored workspace overrides: known, workspace-scoped keys with
 *  valid values only. */
export function validateOverrides(raw: unknown): { overrides: Partial<Settings>; rejected: string[] } {
  const overrides: Record<string, unknown> = {};
  const rejected: string[] = [];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { overrides, rejected };
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const def = settingDef(key);
    if (!def || isApplicationScoped(key)) {
      rejected.push(key);
      continue;
    }
    const v = coerceSetting(def, value);
    if (v === undefined) rejected.push(key);
    else overrides[key] = v;
  }
  return { overrides: overrides as Partial<Settings>, rejected };
}

/** Switch to the overrides of the folder at `root` (null: no folder). */
export async function loadWorkspaceSettings(root: string | null): Promise<string[]> {
  persistWorkspace.flush();
  if (!root) {
    update({ workspace: {}, workspaceRoot: null });
    return [];
  }
  update({ workspace: {}, workspaceRoot: root });
  let raw: unknown = null;
  try {
    raw = await ipc.getSettings(workspaceScope(root));
  } catch (err) {
    console.error("Failed to load workspace settings", err);
  }
  // Another folder may have been opened while loading.
  if (useSettings.getState().workspaceRoot !== root) return [];
  const { overrides, rejected } = validateOverrides(raw);
  update({ workspace: overrides });
  return rejected;
}

export function getSetting<K extends SettingKey>(key: K): Settings[K] {
  return useSettings.getState().settings[key];
}

/** Change one setting in a scope. Invalid values are ignored (returns
 *  false), as are workspace changes with no folder open or to settings
 *  that apply to the whole application. */
export function setSetting<K extends SettingKey>(key: K, value: Settings[K], scope: SettingsScope = "user"): boolean {
  const def = settingDef(key);
  if (!def) return false;
  const v = coerceSetting(def, value);
  if (v === undefined) return false;
  if (scope === "workspace") {
    const root = useSettings.getState().workspaceRoot;
    if (!root || isApplicationScoped(key)) return false;
    const workspace = { ...useSettings.getState().workspace, [key]: v };
    update({ workspace });
    persistWorkspace(root, workspace);
    return true;
  }
  const user = { ...useSettings.getState().user, [key]: v } as Settings;
  update({ user });
  persistUser(user);
  return true;
}

/** User scope: back to the default. Workspace scope: remove the override. */
export function resetSetting(key: SettingKey, scope: SettingsScope = "user"): void {
  if (scope === "workspace") {
    const { workspace, workspaceRoot } = useSettings.getState();
    if (!workspaceRoot || !(key in workspace)) return;
    const next = { ...workspace };
    delete next[key];
    update({ workspace: next });
    persistWorkspace(workspaceRoot, next);
    return;
  }
  setSetting(key, DEFAULT_SETTINGS[key]);
}

export function resetAllSettings(scope: SettingsScope = "user"): void {
  if (scope === "workspace") {
    const root = useSettings.getState().workspaceRoot;
    if (!root) return;
    update({ workspace: {} });
    persistWorkspace(root, {});
    return;
  }
  update({ user: DEFAULT_SETTINGS });
  persistUser(DEFAULT_SETTINGS);
}

/** Replace all user settings with an imported document. Returns rejected keys. */
export function importSettings(raw: unknown): string[] {
  const { settings, rejected } = validateSettings(raw);
  update({ user: settings });
  persistUser(settings);
  return rejected;
}

export function exportSettings(): string {
  return JSON.stringify(diffFromDefaults(useSettings.getState().user), null, 2);
}

export function flushSettings(): void {
  persistUser.flush();
  persistWorkspace.flush();
}

/** React hook for one effective setting. */
export function useSetting<K extends SettingKey>(key: K): Settings[K] {
  return useSettings((s) => s.settings[key]);
}
