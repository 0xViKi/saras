import { BUILTIN_THEMES } from "@saras/themes";

/**
 * Declarative settings schema. The settings UI, validation and defaults are
 * all derived from this list, so adding a setting means adding one entry.
 */
export type SettingCategory = "Appearance" | "Editor" | "Files" | "Explorer" | "Keyboard";

interface Base<K extends string, T> {
  key: K;
  category: SettingCategory;
  title: string;
  description: string;
  default: T;
}

export type SettingDef =
  | (Base<string, boolean> & { type: "boolean" })
  | (Base<string, number> & { type: "number"; min: number; max: number; step?: number; unit?: string })
  | (Base<string, string> & { type: "string"; maxLength: number; placeholder?: string })
  | (Base<string, string> & {
      type: "enum";
      options: readonly { value: string; label: string; disabled?: boolean; note?: string }[];
    });

const themeOptions = (kind: "dark" | "light") =>
  BUILTIN_THEMES.filter((t) => t.kind === kind).map((t) => ({ value: t.id, label: t.name }));

export const SETTINGS = [
  {
    key: "appearance.colorScheme",
    category: "Appearance",
    title: "Color scheme",
    description: "Follow the operating system, or always use a dark or light theme.",
    type: "enum",
    default: "system",
    options: [
      { value: "system", label: "Match system" },
      { value: "dark", label: "Dark" },
      { value: "light", label: "Light" },
    ],
  },
  {
    key: "appearance.darkTheme",
    category: "Appearance",
    title: "Dark theme",
    description: "Theme used when the color scheme is dark.",
    type: "enum",
    default: "saras-dark",
    options: themeOptions("dark"),
  },
  {
    key: "appearance.lightTheme",
    category: "Appearance",
    title: "Light theme",
    description: "Theme used when the color scheme is light.",
    type: "enum",
    default: "saras-light",
    options: themeOptions("light"),
  },
  {
    key: "editor.fontFamily",
    category: "Editor",
    title: "Font family",
    description: "Comma-separated list of fonts. JetBrains Mono is bundled.",
    type: "string",
    maxLength: 300,
    default: '"JetBrains Mono Variable", "Cascadia Code", Consolas, "DejaVu Sans Mono", monospace',
  },
  { key: "editor.fontSize", category: "Editor", title: "Font size", description: "Editor font size in pixels.", type: "number", min: 8, max: 40, step: 0.5, unit: "px", default: 13.5 },
  { key: "editor.lineHeight", category: "Editor", title: "Line height", description: "Line height as a multiple of the font size.", type: "number", min: 1, max: 3, step: 0.05, default: 1.6 },
  { key: "editor.fontLigatures", category: "Editor", title: "Font ligatures", description: "Render programming ligatures such as => and != when the font provides them.", type: "boolean", default: true },
  { key: "editor.tabSize", category: "Editor", title: "Tab size", description: "Width of a tab and of one indentation level, in spaces.", type: "number", min: 1, max: 16, step: 1, default: 4 },
  { key: "editor.insertSpaces", category: "Editor", title: "Insert spaces", description: "Indent with spaces instead of tab characters.", type: "boolean", default: true },
  {
    key: "editor.lineNumbers",
    category: "Editor",
    title: "Line numbers",
    description: "Absolute, relative to the cursor, or hidden.",
    type: "enum",
    default: "on",
    options: [
      { value: "on", label: "On" },
      { value: "relative", label: "Relative" },
      { value: "off", label: "Off" },
    ],
  },
  { key: "editor.wordWrap", category: "Editor", title: "Word wrap", description: "Wrap long lines at the edge of the editor.", type: "boolean", default: false },
  { key: "editor.highlightActiveLine", category: "Editor", title: "Highlight current line", description: "Tint the line that holds the cursor.", type: "boolean", default: true },
  { key: "editor.bracketMatching", category: "Editor", title: "Bracket matching", description: "Highlight the bracket matching the one next to the cursor.", type: "boolean", default: true },
  { key: "editor.autoCloseBrackets", category: "Editor", title: "Auto-close brackets and quotes", description: "Insert the closing bracket or quote when typing the opening one.", type: "boolean", default: true },
  { key: "editor.autocomplete", category: "Editor", title: "Suggestions", description: "Show completion suggestions while typing.", type: "boolean", default: true },
  {
    key: "editor.renderWhitespace",
    category: "Editor",
    title: "Render whitespace",
    description: "Make spaces and tabs visible.",
    type: "enum",
    default: "trailing",
    options: [
      { value: "none", label: "None" },
      { value: "trailing", label: "Trailing only" },
      { value: "all", label: "All" },
    ],
  },
  { key: "editor.foldGutter", category: "Editor", title: "Folding controls", description: "Show fold markers in the gutter.", type: "boolean", default: true },
  {
    key: "files.autoSave",
    category: "Files",
    title: "Auto save",
    description: "Save changed files automatically.",
    type: "enum",
    default: "off",
    options: [
      { value: "off", label: "Off" },
      { value: "afterDelay", label: "After a delay" },
      { value: "onFocusChange", label: "When switching tabs or windows" },
    ],
  },
  { key: "files.autoSaveDelay", category: "Files", title: "Auto save delay", description: "Delay before saving when auto save is 'After a delay'.", type: "number", min: 200, max: 60000, step: 100, unit: "ms", default: 1000 },
  { key: "files.trimTrailingWhitespace", category: "Files", title: "Trim trailing whitespace", description: "Remove trailing spaces and tabs when saving.", type: "boolean", default: false },
  { key: "files.insertFinalNewline", category: "Files", title: "Insert final newline", description: "End files with a newline when saving.", type: "boolean", default: false },
  {
    key: "files.defaultLineEnding",
    category: "Files",
    title: "Line ending for new files",
    description: "Existing files always keep their own line endings.",
    type: "enum",
    default: "auto",
    options: [
      { value: "auto", label: "Platform default" },
      { value: "lf", label: "LF (\\n)" },
      { value: "crlf", label: "CRLF (\\r\\n)" },
    ],
  },
  { key: "files.hotExit", category: "Files", title: "Keep unsaved changes on quit", description: "Quit without prompting and restore unsaved changes next time. When off, Saras asks to save first.", type: "boolean", default: true },
  { key: "files.restoreSession", category: "Files", title: "Restore previous session", description: "Reopen the last folder and tabs on startup.", type: "boolean", default: true },
  { key: "files.deleteToTrash", category: "Files", title: "Delete to trash", description: "Move deleted files to the system trash instead of deleting them permanently.", type: "boolean", default: true },
  { key: "files.confirmDelete", category: "Files", title: "Confirm delete", description: "Ask before deleting files and folders.", type: "boolean", default: true },
  { key: "explorer.showHidden", category: "Explorer", title: "Show hidden files", description: "Show dot-files and files with the hidden attribute.", type: "boolean", default: false },
  {
    key: "keyboard.profile",
    category: "Keyboard",
    title: "Keyboard profile",
    description: "Shortcut scheme for the whole application.",
    type: "enum",
    default: "vscode",
    options: [
      { value: "vscode", label: "VS Code" },
      { value: "vim", label: "Vim", disabled: true, note: "Not available yet (planned for the editor phase)" },
      { value: "emacs", label: "Emacs", disabled: true, note: "Not available yet (planned for the editor phase)" },
    ],
  },
] as const satisfies readonly SettingDef[];

export type SettingKey = (typeof SETTINGS)[number]["key"];

type ValueOf<D> = D extends { type: "boolean" } ? boolean : D extends { type: "number" } ? number : string;
export type Settings = { [D in (typeof SETTINGS)[number] as D["key"]]: ValueOf<D> };

export const DEFAULT_SETTINGS = Object.fromEntries(SETTINGS.map((s) => [s.key, s.default])) as Settings;

export function settingDef(key: string): SettingDef | undefined {
  return (SETTINGS as readonly SettingDef[]).find((s) => s.key === key);
}

/** Check one value against its definition; returns the value to store, or
 *  undefined if it is invalid. */
export function coerceSetting(def: SettingDef, value: unknown): boolean | number | string | undefined {
  switch (def.type) {
    case "boolean":
      return typeof value === "boolean" ? value : undefined;
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
      return Math.min(def.max, Math.max(def.min, value));
    }
    case "string":
      return typeof value === "string" && value.length <= def.maxLength ? value : undefined;
    case "enum":
      return typeof value === "string" && def.options.some((o) => o.value === value && !("disabled" in o && o.disabled))
        ? value
        : undefined;
  }
}

export interface ValidationResult {
  settings: Settings;
  /** Keys that were present but invalid and were reset to defaults. */
  rejected: string[];
}

/** Merge stored or imported settings over the defaults, discarding unknown
 *  keys and invalid values. */
export function validateSettings(raw: unknown): ValidationResult {
  const settings = { ...DEFAULT_SETTINGS } as Record<string, unknown>;
  const rejected: string[] = [];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { settings: settings as Settings, rejected };
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const def = settingDef(key);
    if (!def) continue;
    const v = coerceSetting(def, value);
    if (v === undefined) rejected.push(key);
    else settings[key] = v;
  }
  return { settings: settings as Settings, rejected };
}

/** Only values that differ from the defaults are persisted, so changing a
 *  default in a later release reaches users who never touched it. */
export function diffFromDefaults(settings: Settings): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(settings).filter(([k, v]) => DEFAULT_SETTINGS[k as SettingKey] !== v),
  );
}
