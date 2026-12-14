import { BUILTIN_THEMES } from "@saras/themes";

/**
 * Declarative settings schema. The settings UI, validation and defaults are
 * all derived from this list, so adding a setting means adding one entry.
 */
export type SettingCategory = "Appearance" | "Workbench" | "Editor" | "Suggestions" | "Files" | "Explorer" | "Search" | "Terminal" | "Source Control" | "Formatting" | "Language Servers" | "AI" | "Keyboard";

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
    key: "workbench.tabLayout",
    category: "Workbench",
    title: "Tab layout",
    description: "Show open editors as a row of tabs above each group, or as a vertical list beside it.",
    type: "enum",
    default: "horizontal",
    options: [
      { value: "horizontal", label: "Horizontal" },
      { value: "vertical", label: "Vertical" },
    ],
  },
  { key: "workbench.verticalTabsWidth", category: "Workbench", title: "Vertical tab list width", description: "Width of the vertical tab list.", type: "number", min: 120, max: 480, step: 10, unit: "px", default: 200 },
  { key: "workbench.breadcrumbs", category: "Workbench", title: "Breadcrumbs", description: "Show the file path and the symbols around the cursor above the editor.", type: "boolean", default: true },
  { key: "workbench.closeEmptyGroups", category: "Workbench", title: "Close empty groups", description: "Close an editor group when its last tab closes.", type: "boolean", default: true },
  { key: "workbench.zenHideTabs", category: "Workbench", title: "Hide tabs in Zen mode", description: "Zen mode also hides tab bars.", type: "boolean", default: false },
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
  { key: "editor.autoIndent", category: "Editor", title: "Auto indent", description: "Keep the indentation on Enter and re-indent lines when typing closing brackets.", type: "boolean", default: true },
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
  { key: "editor.indentGuides", category: "Editor", title: "Indentation guides", description: "Draw vertical guides at each indentation level.", type: "boolean", default: true },
  { key: "editor.activeIndentGuide", category: "Editor", title: "Highlight active indentation guide", description: "Emphasise the guide of the block that holds the cursor.", type: "boolean", default: true },
  { key: "editor.rulers", category: "Editor", title: "Rulers", description: "Columns at which to draw vertical rulers, separated by commas. Leave empty for none.", type: "string", maxLength: 100, placeholder: "80, 120", default: "" },
  { key: "editor.minimap", category: "Editor", title: "Minimap", description: "Show a scaled overview of the document on the right.", type: "boolean", default: false },
  {
    key: "editor.cursorStyle",
    category: "Editor",
    title: "Cursor style",
    description: "Shape of the text cursor.",
    type: "enum",
    default: "line",
    options: [
      { value: "line", label: "Line" },
      { value: "block", label: "Block" },
      { value: "underline", label: "Underline" },
    ],
  },
  { key: "editor.cursorBlinking", category: "Editor", title: "Cursor blinking", description: "Blink the text cursor.", type: "boolean", default: true },
  { key: "editor.autocomplete", category: "Suggestions", title: "Suggestions", description: "Offer completions from the language, the document's words and snippets.", type: "boolean", default: true },
  { key: "editor.suggestOnType", category: "Suggestions", title: "Suggest while typing", description: "Open suggestions automatically. When off, press Ctrl+Space to ask for them.", type: "boolean", default: true },
  { key: "editor.suggestDelay", category: "Suggestions", title: "Suggestion delay", description: "Wait this long after typing before showing suggestions.", type: "number", min: 0, max: 2000, step: 10, unit: "ms", default: 80 },
  { key: "editor.acceptSuggestionOnEnter", category: "Suggestions", title: "Accept with Enter", description: "Enter accepts the selected suggestion. Tab always accepts.", type: "boolean", default: true },
  { key: "editor.wordBasedSuggestions", category: "Suggestions", title: "Words in document", description: "Suggest words that already appear in the document.", type: "boolean", default: true },
  { key: "editor.snippetSuggestions", category: "Suggestions", title: "Snippets", description: "Suggest code snippets for the document's language.", type: "boolean", default: true },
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
  { key: "files.largeFileMode", category: "Files", title: "Large-file mode", description: "Open files above the editor size limit in large-file mode: lines are read from disk as you scroll, with search and line editing, but no syntax highlighting or language features. When off, such files are not opened.", type: "boolean", default: true },
  { key: "files.editorSizeLimit", category: "Files", title: "Editor size limit", description: "Files larger than this open in large-file mode instead of the full editor. Raising it uses more memory per open file.", type: "number", min: 1, max: 128, step: 1, unit: "MB", default: 32 },
  { key: "files.restoreSession", category: "Files", title: "Restore previous session", description: "Reopen the last folder and tabs on startup.", type: "boolean", default: true },
  { key: "files.deleteToTrash", category: "Files", title: "Delete to trash", description: "Move deleted files to the system trash instead of deleting them permanently.", type: "boolean", default: true },
  { key: "files.confirmDelete", category: "Files", title: "Confirm delete", description: "Ask before deleting files and folders.", type: "boolean", default: true },
  { key: "explorer.showHidden", category: "Explorer", title: "Show hidden files", description: "Show dot-files and files with the hidden attribute.", type: "boolean", default: false },
  { key: "search.exclude", category: "Search", title: "Exclude", description: "Comma-separated glob patterns (gitignore syntax) of files and folders that workspace search skips, in addition to ignore files.", type: "string", maxLength: 2000, placeholder: "**/node_modules, *.min.js", default: "**/node_modules" },
  { key: "search.useIgnoreFiles", category: "Search", title: "Use ignore files", description: "Skip files listed in .gitignore, .ignore and the global Git excludes file.", type: "boolean", default: true },
  { key: "search.includeHidden", category: "Search", title: "Search hidden files", description: "Include dot-files and dot-folders in workspace search (the .git folder is always skipped).", type: "boolean", default: false },
  { key: "search.maxResults", category: "Search", title: "Maximum results", description: "Workspace search stops after this many matches.", type: "number", min: 100, max: 200000, step: 100, default: 20000 },
  { key: "search.maxFileSize", category: "Search", title: "Maximum file size", description: "Larger files are skipped by workspace search.", type: "number", min: 1, max: 256, step: 1, unit: "MB", default: 32 },
  { key: "search.searchOnType", category: "Search", title: "Search while typing", description: "Run the workspace search shortly after you stop typing, instead of only on Enter.", type: "boolean", default: true },
  { key: "search.seedWithSelection", category: "Search", title: "Start with the selection", description: "Opening search fills in the selected text from the editor.", type: "boolean", default: true },
  {
    key: "keyboard.profile",
    category: "Keyboard",
    title: "Keyboard profile",
    description: "Shortcut scheme for the whole application.",
    type: "enum",
    default: "vscode",
    options: [
      { value: "vscode", label: "VS Code" },
      { value: "vim", label: "Vim" },
      { value: "emacs", label: "Emacs (common keys; not full Emacs)" },
    ],
  },
  {
    key: "keyboard.vimCtrlKeys",
    category: "Keyboard",
    title: "Vim: use Ctrl keys",
    description: "With the Vim profile, Ctrl+F, Ctrl+D, Ctrl+V, Ctrl+R, Ctrl+W and other keys Vim uses go to Vim while the editor has focus, instead of running application shortcuts.",
    type: "boolean",
    default: true,
  },
  {
    key: "terminal.defaultShell",
    category: "Terminal",
    title: "Default shell",
    description: "Id of the shell new terminals start: bash, zsh, fish, pwsh, powershell, cmd, git-bash, wsl. Empty uses your login shell (Linux) or PowerShell (Windows). The New Terminal menu lists the shells found on this computer.",
    type: "string",
    maxLength: 40,
    default: "",
    placeholder: "System default",
  },
  {
    key: "terminal.customShellPath",
    category: "Terminal",
    title: "Custom shell",
    description: "Full path of a shell to use instead of the default shell, for example /usr/local/bin/nu or C:\\msys64\\usr\\bin\\bash.exe.",
    type: "string",
    maxLength: 400,
    default: "",
    placeholder: "Not set",
  },
  {
    key: "terminal.customShellArgs",
    category: "Terminal",
    title: "Custom shell arguments",
    description: "Arguments for the custom shell, separated by spaces. Use quotes for arguments that contain spaces.",
    type: "string",
    maxLength: 400,
    default: "",
    placeholder: "None",
  },
  {
    key: "terminal.fontFamily",
    category: "Terminal",
    title: "Font family",
    description: "Terminal font. Empty uses the editor font.",
    type: "string",
    maxLength: 200,
    default: "",
    placeholder: "Editor font",
  },
  {
    key: "terminal.fontSize",
    category: "Terminal",
    title: "Font size",
    description: "Terminal font size in pixels. 0 uses the editor font size.",
    type: "number",
    min: 0,
    max: 40,
    unit: "px",
    default: 0,
  },
  {
    key: "terminal.scrollback",
    category: "Terminal",
    title: "Scrollback",
    description: "Lines kept above the visible area of each terminal.",
    type: "number",
    min: 100,
    max: 100000,
    step: 100,
    unit: "lines",
    default: 5000,
  },
  {
    key: "terminal.cursorStyle",
    category: "Terminal",
    title: "Cursor style",
    description: "Shape of the terminal cursor.",
    type: "enum",
    default: "block",
    options: [
      { value: "block", label: "Block" },
      { value: "bar", label: "Bar" },
      { value: "underline", label: "Underline" },
    ],
  },
  {
    key: "terminal.cursorBlink",
    category: "Terminal",
    title: "Blinking cursor",
    description: "Blink the terminal cursor.",
    type: "boolean",
    default: false,
  },
  {
    key: "terminal.copyOnSelection",
    category: "Terminal",
    title: "Copy on selection",
    description: "Copy text to the clipboard as soon as it is selected in a terminal.",
    type: "boolean",
    default: false,
  },
  {
    key: "terminal.confirmOnExit",
    category: "Terminal",
    title: "Confirm quitting with running terminals",
    description: "Ask before quitting Saras while terminals are open, because quitting stops their programs.",
    type: "boolean",
    default: true,
  },
  {
    key: "terminal.closeOnExit",
    category: "Terminal",
    title: "Close when the shell exits",
    description: "Close a terminal when its shell exits successfully. Terminals whose shell fails stay open so the error can be read.",
    type: "boolean",
    default: true,
  },
  {
    key: "git.enabled",
    category: "Source Control",
    title: "Enable Git",
    description: "Show source control for folders inside a Git repository. Git runs only for the open folder.",
    type: "boolean",
    default: true,
  },
  {
    key: "git.path",
    category: "Source Control",
    title: "Git executable",
    description: "Full path to git. Leave empty to find git on PATH (and, on Windows, in the usual install folders). Applies to all workspaces.",
    type: "string",
    maxLength: 1000,
    default: "",
  },
  {
    key: "git.decorations",
    category: "Source Control",
    title: "Explorer decorations",
    description: "Colour changed, added and untracked files in the explorer and on tabs.",
    type: "boolean",
    default: true,
  },
  {
    key: "git.gutterIndicators",
    category: "Source Control",
    title: "Change markers in the editor",
    description: "Mark added, changed and deleted lines in the editor gutter, compared with the staged version of the file.",
    type: "boolean",
    default: true,
  },
  {
    key: "git.confirmSync",
    category: "Source Control",
    title: "Confirm pull and push",
    description: "Ask before pulling or pushing.",
    type: "boolean",
    default: false,
  },
  {
    key: "git.signoff",
    category: "Source Control",
    title: "Sign off commits",
    description: "Add a Signed-off-by trailer to commits.",
    type: "boolean",
    default: false,
  },
  { key: "editor.formatOnSave", category: "Formatting", title: "Format on save", description: "Format a document when you save it (not on auto save). Skipped for languages without a formatter.", type: "boolean", default: false },
  {
    key: "format.provider",
    category: "Formatting",
    title: "Formatter",
    description: "Which formatter to use. Automatic uses the built-in Prettier for the languages it supports, and the language server for the rest.",
    type: "enum",
    default: "auto",
    options: [
      { value: "auto", label: "Automatic" },
      { value: "prettier", label: "Built-in Prettier only" },
      { value: "languageServer", label: "Language server first" },
    ],
  },
  {
    key: "format.preview",
    category: "Formatting",
    title: "Preview changes",
    description: "Show a before-and-after diff to accept before the change is applied. Applied changes can always be undone.",
    type: "enum",
    default: "minify",
    options: [
      { value: "never", label: "Never" },
      { value: "minify", label: "When minifying" },
      { value: "always", label: "Always" },
    ],
  },
  { key: "format.useProjectConfig", category: "Formatting", title: "Use project Prettier config", description: "Read layout options from a JSON .prettierrc, .prettierrc.json or the \"prettier\" key of package.json in the file's folder or above it. Plug-ins and overrides are not loaded.", type: "boolean", default: true },
  { key: "format.printWidth", category: "Formatting", title: "Line width", description: "Prettier wraps lines longer than this.", type: "number", default: 80, min: 20, max: 400 },
  { key: "format.semi", category: "Formatting", title: "Semicolons", description: "Add semicolons at the ends of JavaScript and TypeScript statements.", type: "boolean", default: true },
  { key: "format.singleQuote", category: "Formatting", title: "Single quotes", description: "Prefer single quotes in JavaScript and TypeScript.", type: "boolean", default: false },
  {
    key: "format.trailingComma",
    category: "Formatting",
    title: "Trailing commas",
    description: "Where Prettier adds trailing commas in multi-line lists.",
    type: "enum",
    default: "all",
    options: [
      { value: "all", label: "Wherever valid" },
      { value: "es5", label: "Where valid in ES5" },
      { value: "none", label: "None" },
    ],
  },
  {
    key: "lsp.enabled",
    category: "Language Servers",
    title: "Enable language servers",
    description: "Offer code intelligence (completion, hover, diagnostics, go to definition, rename) from language servers installed on this computer.",
    type: "boolean",
    default: true,
  },
  {
    key: "lsp.autoStart",
    category: "Language Servers",
    title: "Start servers automatically",
    description:
      "Start a language server as soon as a file of its language opens. Language servers may run code from the project (build scripts, compiler plugins), so by default they start only when you choose Start in the status bar.",
    type: "boolean",
    default: false,
  },
  {
    key: "lsp.servers",
    category: "Language Servers",
    title: "Server configuration",
    description:
      'JSON object that overrides or adds servers, e.g. {"typescript": {"command": "/full/path/typescript-language-server"}, "pylsp": {"enabled": false}, "my-server": {"command": "mylsp", "args": ["--stdio"], "languages": ["Ruby"]}}. Commands are program names on PATH or absolute paths.',
    type: "string",
    maxLength: 20000,
    default: "",
  },
  {
    key: "ai.enabled",
    category: "AI",
    title: "Enable the AI assistant",
    description: "Show the AI sidebar and AI commands. Nothing is sent to any provider until you configure one and send a message.",
    type: "boolean",
    default: true,
  },
  {
    key: "ai.workspaceMaxFiles",
    category: "AI",
    title: "Workspace context: maximum files",
    description: "At most this many files are attached when you add the whole workspace as context. You always see the list before anything is sent.",
    type: "number",
    default: 40,
    min: 1,
    max: 1000,
  },
  {
    key: "ai.workspaceMaxKB",
    category: "AI",
    title: "Workspace context: size limit",
    description: "Total size of the files attached as workspace context, and the largest single file attached.",
    type: "number",
    unit: "KB",
    default: 200,
    min: 4,
    max: 4096,
  },
  {
    key: "ai.terminalLines",
    category: "AI",
    title: "Terminal context: lines",
    description: "How many of the last terminal lines are attached as terminal context (a selection in the terminal is used instead when there is one).",
    type: "number",
    default: 200,
    min: 10,
    max: 5000,
  },
  {
    key: "ai.instructions",
    category: "AI",
    title: "Extra instructions",
    description: "Text added to every conversation's instructions, e.g. your preferred languages or style.",
    type: "string",
    maxLength: 4000,
    default: "",
  },
] as const satisfies readonly SettingDef[];

export type SettingKey = (typeof SETTINGS)[number]["key"];

type ValueOf<D> = D extends { type: "boolean" } ? boolean : D extends { type: "number" } ? number : string;
export type Settings = { [D in (typeof SETTINGS)[number] as D["key"]]: ValueOf<D> };

export const DEFAULT_SETTINGS = Object.fromEntries(SETTINGS.map((s) => [s.key, s.default])) as Settings;

/** Settings that apply to the whole application and cannot be set per
 *  workspace (keyboard handling, how quitting works, programs to run). */
// git.path names a program to run, so a folder's settings file must not set it.
const APPLICATION_SCOPED = new Set<string>(["keyboard.profile", "keyboard.vimCtrlKeys", "files.hotExit", "git.path", "lsp.autoStart", "lsp.servers", "terminal.customShellPath", "terminal.customShellArgs", "ai.enabled", "ai.workspaceMaxFiles", "ai.workspaceMaxKB", "ai.terminalLines", "ai.instructions"]);

export function isApplicationScoped(key: string): boolean {
  return APPLICATION_SCOPED.has(key);
}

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
