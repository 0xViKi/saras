import { create } from "zustand";
import { ipc } from "../ipc/client";
import { debounce } from "../lib/timing";
import { DEFAULT_SETTINGS, diffFromDefaults, settingDef, coerceSetting, validateSettings, type SettingKey, type Settings } from "./schema";

interface SettingsState {
  settings: Settings;
  loaded: boolean;
}

export const useSettings = create<SettingsState>(() => ({ settings: DEFAULT_SETTINGS, loaded: false }));

const persist = debounce((settings: Settings) => {
  ipc.putSettings("global", diffFromDefaults(settings)).catch((err) => {
    console.error("Failed to save settings", err);
  });
}, 300);

/** Load settings from the bootstrap payload. Returns keys that were invalid. */
export function initSettings(raw: unknown): string[] {
  const { settings, rejected } = validateSettings(raw);
  useSettings.setState({ settings, loaded: true });
  return rejected;
}

export function getSetting<K extends SettingKey>(key: K): Settings[K] {
  return useSettings.getState().settings[key];
}

/** Change one setting. Invalid values are ignored (returns false). */
export function setSetting<K extends SettingKey>(key: K, value: Settings[K]): boolean {
  const def = settingDef(key);
  if (!def) return false;
  const v = coerceSetting(def, value);
  if (v === undefined) return false;
  const settings = { ...useSettings.getState().settings, [key]: v } as Settings;
  useSettings.setState({ settings });
  persist(settings);
  return true;
}

export function resetSetting(key: SettingKey): void {
  setSetting(key, DEFAULT_SETTINGS[key]);
}

export function resetAllSettings(): void {
  useSettings.setState({ settings: DEFAULT_SETTINGS });
  persist(DEFAULT_SETTINGS);
}

/** Replace all settings with an imported document. Returns rejected keys. */
export function importSettings(raw: unknown): string[] {
  const { settings, rejected } = validateSettings(raw);
  useSettings.setState({ settings });
  persist(settings);
  return rejected;
}

export function exportSettings(): string {
  return JSON.stringify(diffFromDefaults(useSettings.getState().settings), null, 2);
}

export function flushSettings(): void {
  persist.flush();
}

/** React hook for one setting. */
export function useSetting<K extends SettingKey>(key: K): Settings[K] {
  return useSettings((s) => s.settings[key]);
}
