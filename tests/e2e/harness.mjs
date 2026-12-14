/**
 * Test harness: runs the real Saras binary under tauri-driver with an
 * isolated data directory and a scratch workspace.
 *
 * Requirements (Linux): tauri-driver (`cargo install tauri-driver`),
 * WebKitWebDriver (package `webkit2gtk-driver`), and a display. If DISPLAY is
 * unset, Xvfb is started automatically.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { remote } from "webdriverio";

const ROOT = resolve(import.meta.dirname, "../..");
export const BINARY = process.env.SARAS_BINARY ?? join(ROOT, "target/debug/saras");
const MIGRATION = join(ROOT, "crates/persistence/src/migrations/0001_initial.sql");
const DRIVER = process.env.TAURI_DRIVER ?? join(homedir(), ".cargo/bin/tauri-driver");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForPort(port, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const ok = await new Promise((res) => {
      const s = createConnection(port, "127.0.0.1", () => {
        s.end();
        res(true);
      });
      s.on("error", () => res(false));
    });
    if (ok) return;
    await sleep(150);
  }
  throw new Error(`port ${port} did not open`);
}

export class Harness {
  constructor() {
    this.dir = mkdtempSync(join(tmpdir(), "saras-e2e-"));
    this.ws = join(this.dir, "workspace");
    this.dataDir = join(this.dir, "data");
    this.dbPath = join(this.dataDir, "dev.saras.workstation", "saras.db");
    this.env = {
      ...process.env,
      XDG_DATA_HOME: this.dataDir,
      XDG_CONFIG_HOME: join(this.dir, "config"),
      XDG_CACHE_HOME: join(this.dir, "cache"),
      WEBKIT_DISABLE_COMPOSITING_MODE: "1",
      LIBGL_ALWAYS_SOFTWARE: "1",
    };
    this.procs = [];
    this.browser = null;
  }

  async start() {
    if (!this.env.DISPLAY) {
      const display = `:${90 + Math.floor(Math.random() * 9)}`;
      this.procs.push(spawn("Xvfb", [display, "-screen", "0", "1440x900x24"], { stdio: "ignore" }));
      this.env.DISPLAY = display;
      await sleep(500);
    }
    this.port = 4444 + Math.floor(Math.random() * 500);
    const driver = spawn(DRIVER, ["--port", String(this.port), "--native-port", String(this.port + 1000)], {
      env: this.env,
      stdio: ["ignore", "ignore", "pipe"],
    });
    driver.stderr.on("data", (d) => process.env.E2E_VERBOSE && process.stderr.write(d));
    this.procs.push(driver);
    await waitForPort(this.port);
  }

  /** Create the workspace files. `files` maps relative paths to contents. */
  writeWorkspace(files) {
    for (const [rel, content] of Object.entries(files)) {
      const p = join(this.ws, rel);
      mkdirSync(join(p, ".."), { recursive: true });
      writeFileSync(p, content);
    }
  }

  path(rel) {
    return join(this.ws, rel);
  }

  read(rel) {
    return readFileSync(this.path(rel), "utf8");
  }

  /** Open the app database (creating its schema if the app has not run yet). */
  db() {
    mkdirSync(join(this.dbPath, ".."), { recursive: true });
    const db = new DatabaseSync(this.dbPath);
    const version = db.prepare("PRAGMA user_version").get().user_version;
    if (version === 0) {
      db.exec(readFileSync(MIGRATION, "utf8"));
      db.exec("PRAGMA user_version = 1");
    }
    return db;
  }

  /** Pretend the user opened `this.ws` before, with the given session. */
  seedSession(session, recovery = []) {
    const db = this.db();
    const now = Date.now();
    db.prepare("INSERT OR REPLACE INTO recent_paths VALUES (?, 'folder', ?)").run(this.ws, now);
    db.prepare("INSERT OR REPLACE INTO session VALUES (1, ?, ?)").run(JSON.stringify({ version: 1, layout: {}, ...session }), now);
    for (const r of recovery) {
      db.prepare("INSERT OR REPLACE INTO recovery VALUES (?, ?, ?, ?, ?)").run(r.docId, r.path ?? null, r.content, JSON.stringify(r.meta ?? {}), now);
    }
    db.close();
  }

  /** Store global settings before launch. */
  seedSettings(settings) {
    const db = this.db();
    db.prepare("INSERT OR REPLACE INTO settings VALUES ('global', ?, ?)").run(JSON.stringify(settings), Date.now());
    db.close();
  }

  /** Start the app. `args` are passed on its command line. */
  async launch({ args = [] } = {}) {
    this.browser = await remote({
      hostname: "127.0.0.1",
      port: this.port,
      logLevel: "error",
      capabilities: { "tauri:options": { application: BINARY, args } },
    });
    await this.browser.$("body[data-ready='true']").waitForExist({ timeout: 20000 });
    return this.browser;
  }

  /** Close the app after giving debounced persistence time to run. */
  async quit({ settle = 1500 } = {}) {
    if (!this.browser) return;
    await sleep(settle);
    await this.browser.deleteSession().catch(() => {});
    this.browser = null;
    await sleep(500);
  }

  async stop() {
    await this.quit({ settle: 0 });
    for (const p of this.procs.reverse()) p.kill();
    rmSync(this.dir, { recursive: true, force: true });
  }
}

/** Poll `fn` until it returns a truthy value. `detail`, if given, is called
 *  on timeout and its result added to the error, to show the actual state. */
export async function eventually(fn, { timeout = 8000, interval = 150, message = "condition", detail } = {}) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(interval);
  }
  let actual = "";
  if (detail) actual = ` (actual: ${JSON.stringify(await Promise.resolve(detail()).catch((e) => String(e)))})`;
  throw new Error(`timed out waiting for ${message}${last ? `: ${last.message}` : ""}${actual}`);
}

export { sleep };
