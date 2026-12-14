import { LanguageDescription, LanguageSupport, StreamLanguage } from "@codemirror/language";
import { languages as builtin } from "@codemirror/language-data";

/** Languages not covered by @codemirror/language-data, plus extra file
 *  mappings for ones that are. */
const EXTRA: LanguageDescription[] = [
  LanguageDescription.of({
    name: "Batch",
    alias: ["bat", "cmd", "dos"],
    extensions: ["bat", "cmd"],
    load: async () => new LanguageSupport(StreamLanguage.define((await import("./modes/batch")).batch)),
  }),
  LanguageDescription.of({
    name: "Fish",
    alias: ["fish"],
    extensions: ["fish"],
    load: async () => new LanguageSupport(StreamLanguage.define((await import("./modes/fish")).fish)),
  }),
  LanguageDescription.of({
    name: "Mermaid",
    alias: ["mermaid", "mmd"],
    extensions: ["mmd", "mermaid"],
    load: async () => new LanguageSupport(StreamLanguage.define((await import("./modes/mermaid")).mermaid)),
  }),
  // Excalidraw scenes are JSON; Saras shows them as a whiteboard and can
  // also open them as text.
  LanguageDescription.of({
    name: "Excalidraw",
    alias: ["excalidraw"],
    extensions: ["excalidraw"],
    load: async () => (await import("@codemirror/lang-json")).json(),
  }),
];

/** Extra extensions and file names for built-in languages. */
const EXTRA_FILES: Record<string, { extensions?: string[]; filename?: RegExp }> = {
  Shell: { extensions: ["zsh"], filename: /^\.(bashrc|bash_profile|bash_aliases|profile|zshrc|zprofile|zshenv)$/ },
  PostgreSQL: { extensions: ["pgsql", "psql"] },
  MySQL: { extensions: ["mysql"] },
  JSON: { extensions: ["jsonc", "code-workspace"] },
  TOML: { filename: /^(Cargo\.lock|Pipfile|poetry\.lock)$/ },
};

function withExtraFiles(desc: LanguageDescription): LanguageDescription {
  const extra = EXTRA_FILES[desc.name];
  if (!extra) return desc;
  const base = desc.filename;
  const add = extra.filename;
  return LanguageDescription.of({
    name: desc.name,
    alias: desc.alias,
    extensions: [...desc.extensions, ...(extra.extensions ?? [])],
    filename: base && add ? new RegExp(`(?:${base.source})|(?:${add.source})`) : (add ?? base ?? undefined),
    load: () => desc.load(),
  });
}

/** Languages the editor can highlight. Grammars are loaded on first use, so
 *  unused languages cost nothing at startup. */
export const LANGUAGES: readonly LanguageDescription[] = [...builtin.map(withExtraFiles), ...EXTRA];

export const PLAIN_TEXT_ID = "Plain Text";

/** Detect a language from a file name (extension or well-known name such as
 *  "Dockerfile"). Returns null for plain text. */
export function detectLanguage(fileName: string): LanguageDescription | null {
  return LanguageDescription.matchFilename(LANGUAGES, fileName);
}

export function languageById(id: string): LanguageDescription | null {
  if (id === PLAIN_TEXT_ID) return null;
  return LANGUAGES.find((l) => l.name === id) ?? null;
}

/** Load the grammar for a language. Failure (e.g. a broken grammar chunk)
 *  degrades to plain text instead of breaking the editor. */
export async function loadLanguage(desc: LanguageDescription | null): Promise<LanguageSupport | null> {
  if (!desc) return null;
  try {
    return await desc.load();
  } catch (err) {
    console.warn(`Failed to load language ${desc.name}; using plain text`, err);
    return null;
  }
}

export function languageNames(): string[] {
  return [PLAIN_TEXT_ID, ...LANGUAGES.map((l) => l.name).sort((a, b) => a.localeCompare(b))];
}
