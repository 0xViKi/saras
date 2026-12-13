/**
 * Which formatter and minifier serve each language. Minification is only
 * offered where a real parser does it (never a generic whitespace strip
 * that could change meaning).
 */

/** Saras language name -> Prettier parser. */
export const PRETTIER_PARSERS: Record<string, string> = {
  JavaScript: "babel",
  JSX: "babel",
  TypeScript: "typescript",
  TSX: "typescript",
  JSON: "json",
  "JSON-LD": "json",
  CSS: "css",
  SCSS: "scss",
  LESS: "less",
  HTML: "html",
  Vue: "vue",
  Markdown: "markdown",
  YAML: "yaml",
};

/** Saras language name -> minifier, with what it does. */
export const MINIFIERS: Record<string, { id: "json" | "terser" | "csso" | "html"; label: string }> = {
  JSON: { id: "json", label: "JSON (whitespace removed after validating)" },
  "JSON-LD": { id: "json", label: "JSON (whitespace removed after validating)" },
  JavaScript: { id: "terser", label: "JavaScript (Terser: safe compression and local renaming)" },
  CSS: { id: "csso", label: "CSS (csso: structural minification)" },
  HTML: { id: "html", label: "HTML (whitespace collapsed, comments removed, inline CSS and JS minified)" },
};

/** Prettier formats only part of a document for these parsers. */
export const RANGE_PARSERS = new Set(["babel", "typescript", "css", "scss", "less", "json"]);

export function canPrettify(language: string): boolean {
  return language in PRETTIER_PARSERS;
}

export function canMinify(language: string): boolean {
  return language in MINIFIERS;
}
