/**
 * Language server definitions: the built-in list of well-known servers,
 * merged with the user's `lsp.servers` setting. Saras does not install
 * servers; a server is offered when its program is found.
 */

export interface ServerDef {
  id: string;
  name: string;
  /** A bare name looked up on PATH, or an absolute path. */
  command: string;
  args: string[];
  /** Saras language names (as in the language picker) it serves. */
  languages: string[];
  initializationOptions?: unknown;
  /** How to get it, shown when it is not installed. */
  install?: string;
}

/** Saras language name -> LSP languageId. */
export const LSP_LANGUAGE_IDS: Record<string, string> = {
  TypeScript: "typescript",
  TSX: "typescriptreact",
  JavaScript: "javascript",
  JSX: "javascriptreact",
  Python: "python",
  Rust: "rust",
  Go: "go",
  C: "c",
  "C++": "cpp",
  "Objective-C": "objective-c",
  JSON: "json",
  CSS: "css",
  SCSS: "scss",
  LESS: "less",
  HTML: "html",
  Shell: "shellscript",
  YAML: "yaml",
  Java: "java",
  Lua: "lua",
  Ruby: "ruby",
  PHP: "php",
  "C#": "csharp",
  Markdown: "markdown",
  TOML: "toml",
  Zig: "zig",
  Dockerfile: "dockerfile",
  Kotlin: "kotlin",
  Swift: "swift",
};

export function lspLanguageId(language: string): string {
  return LSP_LANGUAGE_IDS[language] ?? language.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

export const BUILTIN_SERVERS: ServerDef[] = [
  {
    id: "typescript",
    name: "TypeScript Language Server",
    command: "typescript-language-server",
    args: ["--stdio"],
    languages: ["TypeScript", "TSX", "JavaScript", "JSX"],
    install: "npm install -g typescript-language-server typescript",
  },
  { id: "pyright", name: "Pyright", command: "pyright-langserver", args: ["--stdio"], languages: ["Python"], install: "npm install -g pyright" },
  { id: "pylsp", name: "Python LSP Server", command: "pylsp", args: [], languages: ["Python"], install: "pip install python-lsp-server" },
  { id: "rust-analyzer", name: "rust-analyzer", command: "rust-analyzer", args: [], languages: ["Rust"], install: "rustup component add rust-analyzer" },
  { id: "gopls", name: "gopls", command: "gopls", args: [], languages: ["Go"], install: "go install golang.org/x/tools/gopls@latest" },
  { id: "clangd", name: "clangd", command: "clangd", args: [], languages: ["C", "C++", "Objective-C"], install: "Install clangd from LLVM or your package manager" },
  {
    id: "json",
    name: "JSON Language Server",
    command: "vscode-json-language-server",
    args: ["--stdio"],
    languages: ["JSON"],
    install: "npm install -g vscode-langservers-extracted",
  },
  {
    id: "css",
    name: "CSS Language Server",
    command: "vscode-css-language-server",
    args: ["--stdio"],
    languages: ["CSS", "SCSS", "LESS"],
    install: "npm install -g vscode-langservers-extracted",
  },
  {
    id: "html",
    name: "HTML Language Server",
    command: "vscode-html-language-server",
    args: ["--stdio"],
    languages: ["HTML"],
    install: "npm install -g vscode-langservers-extracted",
  },
  { id: "bash", name: "Bash Language Server", command: "bash-language-server", args: ["start"], languages: ["Shell"], install: "npm install -g bash-language-server" },
  { id: "yaml", name: "YAML Language Server", command: "yaml-language-server", args: ["--stdio"], languages: ["YAML"], install: "npm install -g yaml-language-server" },
  { id: "lua", name: "Lua Language Server", command: "lua-language-server", args: [], languages: ["Lua"] },
  { id: "jdtls", name: "Eclipse JDT Language Server", command: "jdtls", args: [], languages: ["Java"] },
  { id: "csharp-ls", name: "csharp-ls", command: "csharp-ls", args: [], languages: ["C#"], install: "dotnet tool install --global csharp-ls" },
  { id: "taplo", name: "Taplo", command: "taplo", args: ["lsp", "stdio"], languages: ["TOML"], install: "cargo install taplo-cli --features lsp" },
];

export interface ServerConfigResult {
  servers: ServerDef[];
  errors: string[];
}

/**
 * Merge the built-in servers with the user's `lsp.servers` JSON:
 *
 * ```json
 * { "typescript": { "command": "/opt/tsls/bin/typescript-language-server" },
 *   "pylsp": { "enabled": false },
 *   "my-server": { "command": "mylsp", "args": ["--stdio"], "languages": ["Ruby"] } }
 * ```
 */
export function resolveServers(userJson: string): ServerConfigResult {
  const errors: string[] = [];
  const byId = new Map(BUILTIN_SERVERS.map((s) => [s.id, { ...s, args: [...s.args], languages: [...s.languages] }]));
  const text = userJson.trim();
  if (text) {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (e) {
      return { servers: [...byId.values()], errors: [`lsp.servers is not valid JSON: ${(e as Error).message}`] };
    }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return { servers: [...byId.values()], errors: ["lsp.servers must be an object of server definitions"] };
    }
    for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof value !== "object" || value === null) {
        errors.push(`${id}: expected an object`);
        continue;
      }
      const v = value as Record<string, unknown>;
      if (v.enabled === false) {
        byId.delete(id);
        continue;
      }
      const base = byId.get(id);
      const command = typeof v.command === "string" ? v.command : base?.command;
      const args = Array.isArray(v.args) && v.args.every((a) => typeof a === "string") ? (v.args as string[]) : base?.args ?? [];
      const languages =
        Array.isArray(v.languages) && v.languages.every((a) => typeof a === "string") ? (v.languages as string[]) : base?.languages ?? [];
      if (!command) {
        errors.push(`${id}: "command" is required`);
        continue;
      }
      if (languages.length === 0) {
        errors.push(`${id}: "languages" is required`);
        continue;
      }
      if (/[\\/]/.test(command) && !isAbsolute(command)) {
        errors.push(`${id}: the command must be a program name on PATH or an absolute path`);
        continue;
      }
      byId.set(id, {
        id,
        name: typeof v.name === "string" ? v.name : base?.name ?? id,
        command,
        args,
        languages,
        initializationOptions: v.initializationOptions ?? base?.initializationOptions,
        install: base?.install,
      });
    }
  }
  return { servers: [...byId.values()], errors };
}

function isAbsolute(p: string): boolean {
  return p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\");
}

/** Servers for a language, in preference order (user entries win). */
export function serversFor(servers: ServerDef[], language: string): ServerDef[] {
  return servers.filter((s) => s.languages.includes(language));
}

// ---------------------------------------------------------------------------
// File URIs

/** An absolute path as a file URI (Windows paths get a drive segment). */
export function pathToUri(path: string): string {
  let p = path.replace(/\\/g, "/");
  if (/^[A-Za-z]:\//.test(p)) p = "/" + p;
  else if (p.startsWith("//")) {
    // UNC: //server/share/x -> file://server/share/x
    return "file:" + encodePath(p);
  }
  return "file://" + encodePath(p);
}

function encodePath(p: string): string {
  return p
    .split("/")
    .map((seg, i) => (i === 1 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
    .join("/");
}

/** A file URI as a native path, or null for other schemes. */
export function uriToPath(uri: string, windows: boolean): string | null {
  const m = /^file:\/\/([^/]*)(\/.*)?$/i.exec(uri);
  if (!m) return null;
  const host = m[1] ?? "";
  let path = decodeURIComponent(m[2] ?? "/");
  if (windows) {
    if (/^\/[A-Za-z]:/.test(path)) path = path.slice(1);
    path = path.replace(/\//g, "\\");
    if (host && host !== "localhost") return `\\\\${host}${path}`;
    // Normalise the drive letter's case as servers vary.
    return path.replace(/^([a-z]):/, (_, d: string) => `${d.toUpperCase()}:`);
  }
  if (host && host !== "localhost") return null;
  return path;
}
