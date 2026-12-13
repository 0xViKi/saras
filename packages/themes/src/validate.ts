import { BUILTIN_THEMES } from "./presets";
import type { Theme } from "./types";

const reference = BUILTIN_THEMES[0]!;

/** Colours are restricted to formats that cannot smuggle other CSS. */
const COLOR = /^(#[0-9a-fA-F]{3,8}|rgba?\(\s*[\d.\s,%]+\)|hsla?\(\s*[\d.\s,%deg]+\))$/;
const SHADOW = /^[\w\s#.,()%-]+$/;

export class ThemeValidationError extends Error {}

/**
 * Validate an imported theme. Unknown keys are dropped, missing colours fall
 * back to the built-in theme of the same kind, and values that are not plain
 * colours are rejected.
 */
export function parseTheme(input: unknown): Theme {
  if (typeof input !== "object" || input === null) {
    throw new ThemeValidationError("A theme must be a JSON object.");
  }
  const raw = input as Record<string, unknown>;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) {
    throw new ThemeValidationError("Theme id must be lowercase letters, digits and dashes.");
  }
  if (!name || name.length > 80) {
    throw new ThemeValidationError("Theme name is required (at most 80 characters).");
  }
  const kind = raw.kind === "light" ? "light" : "dark";
  const base = BUILTIN_THEMES.find((t) => t.kind === kind) ?? reference;
  return {
    id,
    name,
    kind,
    ui: mergeGroup("ui", base.ui, raw.ui),
    editor: mergeGroup("editor", base.editor, raw.editor),
    syntax: mergeGroup("syntax", base.syntax, raw.syntax),
  };
}

function mergeGroup<T extends object>(group: string, base: T, input: unknown): T {
  const out = { ...base } as Record<string, string>;
  if (input === undefined) return out as T;
  if (typeof input !== "object" || input === null) {
    throw new ThemeValidationError(`"${group}" must be an object.`);
  }
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!(key in base)) continue;
    const pattern = key === "shadow" ? SHADOW : COLOR;
    if (typeof value !== "string" || !pattern.test(value.trim())) {
      throw new ThemeValidationError(`${group}.${key} is not a valid colour.`);
    }
    out[key] = value.trim();
  }
  return out as T;
}

export function serializeTheme(theme: Theme): string {
  return JSON.stringify(theme, null, 2);
}
