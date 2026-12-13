import { LanguageDescription, type LanguageSupport } from "@codemirror/language";
import { languages as builtin } from "@codemirror/language-data";

/** Languages the editor can highlight. Grammars are loaded on first use, so
 *  unused languages cost nothing at startup. */
export const LANGUAGES: readonly LanguageDescription[] = builtin;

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
