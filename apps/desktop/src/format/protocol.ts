/** Messages between the app and the formatting worker. */

export type FormatterId = "prettier" | "json" | "terser" | "csso" | "html";

export interface PrettierOptions {
  printWidth: number;
  tabWidth: number;
  useTabs: boolean;
  semi: boolean;
  singleQuote: boolean;
  trailingComma: "all" | "es5" | "none";
  /** Extra options from the project's Prettier config. */
  project?: Record<string, unknown>;
}

export interface WorkerRequest {
  id: number;
  op: "format" | "minify";
  /** Saras language name. */
  language: string;
  text: string;
  /** Format only this range (formatters that support it). */
  range?: { from: number; to: number };
  prettier: PrettierOptions;
}

/** Minimal edits that turn the input into the output. */
export interface TextEdit {
  from: number;
  to: number;
  insert: string;
}

export type WorkerResponse =
  | { id: number; ok: true; edits: TextEdit[]; length: number; ms: number }
  | { id: number; ok: false; error: string; syntax: boolean };
