import { applyTheme, BUILTIN_THEMES, type Theme } from "@saras/themes";
import { useEffect, useSyncExternalStore } from "react";
import { getSetting, useSettings } from "./settings/store";

const darkQuery = () => window.matchMedia("(prefers-color-scheme: dark)");

function systemIsDark(): boolean {
  return typeof window === "undefined" || !window.matchMedia ? true : darkQuery().matches;
}

function themeById(id: string, kind: "dark" | "light"): Theme {
  return BUILTIN_THEMES.find((t) => t.id === id) ?? BUILTIN_THEMES.find((t) => t.kind === kind)!;
}

/** The theme implied by the current settings and system preference. */
export function activeTheme(): Theme {
  const scheme = getSetting("appearance.colorScheme");
  const dark = scheme === "dark" || (scheme === "system" && systemIsDark());
  return dark ? themeById(getSetting("appearance.darkTheme"), "dark") : themeById(getSetting("appearance.lightTheme"), "light");
}

function subscribeSystem(cb: () => void) {
  const q = darkQuery();
  q.addEventListener("change", cb);
  return () => q.removeEventListener("change", cb);
}

/** Keep the document's theme and editor font variables in sync with settings. */
export function useThemeSync(): void {
  const settings = useSettings((s) => s.settings);
  const systemDark = useSyncExternalStore(subscribeSystem, systemIsDark);
  useEffect(() => {
    const theme = activeTheme();
    applyTheme(theme);
    const root = document.documentElement.style;
    root.setProperty("--editor-font-family", settings["editor.fontFamily"]);
    root.setProperty("--editor-font-size", `${settings["editor.fontSize"]}px`);
    root.setProperty("--editor-line-height", String(settings["editor.lineHeight"]));
    root.setProperty("--editor-ligatures", settings["editor.fontLigatures"] ? "normal" : "none");
    window.dispatchEvent(new Event("saras:theme-applied"));
  }, [settings, systemDark]);
}
