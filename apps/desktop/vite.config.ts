import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

/**
 * The app runs with `freezePrototype` (see docs/SECURITY.md), which makes
 * `obj.toString = fn` throw on any plain object because the inherited
 * property is read-only. xterm.js assigns `toString` on one namespace
 * object; define that property instead so the hardening can stay on.
 */
function frozenPrototypeCompat(): Plugin {
  return {
    name: "saras-frozen-prototype-compat",
    transform(code, id) {
      if (!id.includes("@xterm/xterm/lib/xterm.mjs")) return null;
      const out = code.replace(
        /\b([A-Za-z_$][\w$]*)\.toString=([A-Za-z_$][\w$]*);/g,
        "Object.defineProperty($1,\"toString\",{value:$2,writable:true,configurable:true});",
      );
      return out === code ? null : { code: out, map: null };
    },
  };
}

const host = process.env.TAURI_DEV_HOST;

// https://v2.tauri.app/start/frontend/vite/
export default defineConfig({
  plugins: [react(), frozenPrototypeCompat()],
  clearScreen: false,
  // Served as-is in development so the transform above also applies there.
  optimizeDeps: { exclude: ["@xterm/xterm"] },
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
