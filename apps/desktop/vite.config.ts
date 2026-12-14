import react from "@vitejs/plugin-react";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, parseAst, type Plugin } from "vite";

/** Properties of `Object.prototype` that libraries assign on plain objects. */
const FROZEN_PROPS = new Set(["toString", "valueOf", "toLocaleString", "constructor"]);
const MAY_ASSIGN = /\.(toString|valueOf|toLocaleString|constructor)\s*=(?!=)/;

type AstNode = { type: string; start: number; end: number; [k: string]: unknown };

/**
 * The app runs with `freezePrototype` (see docs/SECURITY.md), which makes
 * `obj.toString = fn` throw on any object that inherits the read-only
 * property from `Object.prototype`. Some dependencies do this (xterm.js on
 * a namespace object, dayjs in Mermaid on its prototype). Rewrite each such
 * assignment into `Object.defineProperty`, which defines an own property
 * instead, so the hardening can stay on.
 */
export function rewritePrototypeAssignments(code: string): string | null {
  if (!MAY_ASSIGN.test(code)) return null;
  let ast: AstNode;
  try {
    ast = parseAst(code) as unknown as AstNode;
  } catch {
    return null;
  }
  const edits: { start: number; end: number; text: string }[] = [];
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const n of node) visit(n);
      return;
    }
    const n = node as AstNode;
    if (n.type === "AssignmentExpression" && n.operator === "=") {
      const left = n.left as AstNode;
      const prop = left.property as AstNode | undefined;
      if (left.type === "MemberExpression" && !left.computed && prop?.type === "Identifier" && FROZEN_PROPS.has(prop.name as string)) {
        const obj = left.object as AstNode;
        const right = n.right as AstNode;
        visit(right);
        edits.push({
          start: n.start,
          end: n.end,
          text: `__sarasDefine(${code.slice(obj.start, obj.end)}, ${JSON.stringify(prop.name)}, ${code.slice(right.start, right.end)})`,
        });
        return;
      }
    }
    for (const key of Object.keys(n)) if (key !== "type" && key !== "start" && key !== "end") visit(n[key]);
  };
  visit(ast);
  if (!edits.length) return null;
  // Nested edits are skipped by `visit`, so edits never overlap.
  edits.sort((x, y) => y.start - x.start);
  let out = code;
  for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  // Returns the value, like the assignment it replaces.
  const helper =
    "function __sarasDefine(o, k, v) { if (Object.prototype.hasOwnProperty.call(o, k)) o[k] = v; else Object.defineProperty(o, k, { value: v, writable: true, configurable: true, enumerable: true }); return v; }\n";
  // After any "use strict" prologue, which must stay first.
  const body = (ast.body as AstNode[] | undefined) ?? [];
  let at = 0;
  for (const st of body) {
    if (st.type === "ExpressionStatement" && typeof st.directive === "string") at = st.end;
    else break;
  }
  return out.slice(0, at) + (at ? "\n" : "") + helper + out.slice(at);
}

function frozenPrototypeCompat(): Plugin {
  return {
    name: "saras-frozen-prototype-compat",
    transform(code, id) {
      if (!id.includes("node_modules") || !/\.(m?js|cjs)(\?|$)/.test(id)) return null;
      const out = rewritePrototypeAssignments(code);
      return out === null ? null : { code: out, map: null };
    },
  };
}

/**
 * Excalidraw loads its fonts from `window.EXCALIDRAW_ASSET_PATH` (or a
 * CDN, which the CSP blocks). Serve them from the app itself, under
 * /excalidraw-assets/fonts/, in development and in the build.
 */
function excalidrawFonts(): Plugin {
  const fontsDir = join(dirname(createRequire(import.meta.url).resolve("@excalidraw/excalidraw")), "fonts");
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const p = join(dir, name);
      return statSync(p).isDirectory() ? walk(p) : [p];
    });
  return {
    name: "saras-excalidraw-fonts",
    configureServer(server) {
      server.middlewares.use("/excalidraw-assets/fonts", (req, res, next) => {
        const rel = decodeURIComponent((req.url ?? "").split("?")[0] ?? "");
        const file = join(fontsDir, rel);
        if (!file.startsWith(fontsDir + sep) || !existsSync(file) || !statSync(file).isFile()) return next();
        res.setHeader("Content-Type", "font/woff2");
        res.end(readFileSync(file));
      });
    },
    generateBundle() {
      for (const file of walk(fontsDir)) {
        this.emitFile({ type: "asset", fileName: `excalidraw-assets/fonts/${relative(fontsDir, file).split(sep).join("/")}`, source: readFileSync(file) });
      }
    },
  };
}

const host = process.env.TAURI_DEV_HOST;

// https://v2.tauri.app/start/frontend/vite/
export default defineConfig({
  plugins: [react(), frozenPrototypeCompat(), excalidrawFonts()],
  clearScreen: false,
  // Pre-bundled dependencies get the same rewrite in development.
  optimizeDeps: { rolldownOptions: { plugins: [frozenPrototypeCompat()] } },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  resolve: {
    alias: { "clean-css": fileURLToPath(new URL("./src/format/clean-css-stub.ts", import.meta.url)) },
  },
  // Module workers, so the formatting worker can load formatters on demand.
  worker: { format: "es" },
  build: {
    target: process.env.TAURI_ENV_PLATFORM === "windows" ? "chrome105" : "safari15",
    minify: process.env.TAURI_ENV_DEBUG ? false : "esbuild",
    sourcemap: Boolean(process.env.TAURI_ENV_DEBUG),
    chunkSizeWarningLimit: 900,
  },
});
