import type { Theme } from "./types";

const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** Flatten a theme into CSS custom properties (`--ui-text`, `--syntax-keyword`...). */
export function themeToCssVars(theme: Theme): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const [group, values] of Object.entries({
    ui: theme.ui,
    editor: theme.editor,
    syntax: theme.syntax,
  })) {
    for (const [key, value] of Object.entries(values)) {
      vars[`--${group}-${kebab(key)}`] = value;
    }
  }
  return vars;
}

/** Apply a theme to an element (normally `<html>`). Switching is instant: every
 *  component, including the editor, reads colours from these variables. */
export function applyTheme(theme: Theme, el: HTMLElement = document.documentElement): void {
  for (const [name, value] of Object.entries(themeToCssVars(theme))) {
    el.style.setProperty(name, value);
  }
  el.dataset.themeKind = theme.kind;
  el.style.colorScheme = theme.kind;
}
