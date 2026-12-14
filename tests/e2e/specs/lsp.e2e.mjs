import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, afterEach, before, describe, test } from "node:test";
import { Key } from "webdriverio";
import { eventually, Harness, sleep } from "../harness.mjs";

/** Phase 3: language servers, against a real typescript-language-server
 *  (installed as a dev dependency of this package). */

const E2E = resolve(import.meta.dirname, "..");
const TSLS = join(E2E, "node_modules/.bin", process.platform === "win32" ? "typescript-language-server.cmd" : "typescript-language-server");
const TSSERVER = join(E2E, "node_modules/typescript/lib/tsserver.js");

const h = new Harness();
let browser;

const press = (...keys) => browser.keys(keys);
const type = async (text) => {
  for (const ch of text) await browser.keys(ch);
};
const text = (sel) => browser.execute((s) => document.querySelector(s)?.textContent ?? null, sel);
const activeLabel = () => text(".tab.is-active .tab__label");
const lspStatus = () => browser.execute(() => document.querySelector("[data-lsp-status]")?.getAttribute("data-lsp-status") ?? null);
const problemCounts = () => browser.execute(() => document.querySelector("[data-problem-counts]")?.getAttribute("data-problem-counts") ?? null);
/** Visible editor text (the active group's editor). */
const editorText = () =>
  browser.execute(() =>
    [...document.querySelectorAll(".cm-editor")]
      .filter((e) => e.offsetParent !== null)
      .map((e) => [...e.querySelectorAll(".cm-line")].map((l) => l.textContent).join("\n"))
      .join("\n---\n"),
  );
const clickDialogButton = (label) =>
  browser.execute((l) => {
    const b = [...document.querySelectorAll(".dialog__buttons button")].find((x) => x.textContent.trim() === l);
    b?.click();
    return !!b;
  }, label);

const available = existsSync(TSLS) && existsSync(TSSERVER);

before(async () => {
  h.writeWorkspace({
    "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, noEmit: true, target: "es2022", module: "es2022", moduleResolution: "bundler" } }),
    "util.ts": 'export function greet(name: string): string {\n  return "hi " + name;\n}\n\nexport const onlyInUtil = 1;\n',
    "main.ts": 'import { greet } from "./util";\nconst n: number = greet("a");\nconsole.log(greet("b"), n);\n',
  });
  await h.start();
});

afterEach(async () => {
  await h.quit({ settle: 300 });
});

after(async () => {
  await h.stop();
});

describe("language servers", { skip: !available && "typescript-language-server is not installed in tests/e2e" }, () => {
  test("start on request, diagnostics, completion, definition, rename, stop", async () => {
    h.seedSettings({
      "lsp.servers": JSON.stringify({ typescript: { command: TSLS, initializationOptions: { tsserver: { path: TSSERVER } } } }),
    });
    h.seedSession({
      workspace: { root: h.ws, expanded: [h.ws] },
      docs: [{ id: "m", path: h.path("main.ts"), untitledIndex: null, pinned: false, selection: null, scrollTop: 0, languageId: "TypeScript" }],
      activeId: "m",
    });
    browser = await h.launch();
    await eventually(async () => (await editorText()).includes("greet"), { message: "main.ts open" });

    // Found, but not started without asking.
    await eventually(async () => (await lspStatus()) === "stopped", { message: "server offered", detail: lspStatus });
    await sleep(800);
    assert.equal(await lspStatus(), "stopped", "servers never start on their own by default");

    await browser.$("[data-lsp-status]").click();
    await browser.$(".dialog").waitForDisplayed();
    assert.ok(await clickDialogButton("Start"));
    await eventually(async () => (await lspStatus()) === "running", { timeout: 20000, message: "server running", detail: lspStatus });

    // Diagnostics: the type error on line 2.
    await eventually(async () => (await problemCounts()) === "1,0", { timeout: 20000, message: "one error", detail: problemCounts });
    await eventually(() => browser.execute(() => document.querySelectorAll(".cm-lintRange-error").length > 0), { message: "error underline" });
    await press(Key.Ctrl, Key.Shift, "m");
    await eventually(() => browser.execute(() => document.querySelectorAll("[data-problem]").length === 1), { message: "problems row" });
    assert.match(await text("[data-problem]"), /not assignable to type 'number'/);

    // Fix it with an incremental edit; the error goes away.
    await browser.$(".cm-content").click();
    await press(Key.Ctrl, Key.Home);
    await press(Key.ArrowDown);
    await press(Key.Home);
    await press(Key.Shift, Key.End);
    await type("const n: string = greet('a');");
    await eventually(async () => (await problemCounts()) === "0,0", { timeout: 15000, message: "error fixed", detail: problemCounts });
    assert.equal(await browser.execute(() => document.querySelectorAll("[data-problem]").length), 0);

    // Completion from the server.
    await press(Key.Ctrl, Key.End);
    await type("gre");
    await eventually(() => browser.execute(() => [...document.querySelectorAll(".cm-tooltip-autocomplete li")].some((li) => li.textContent.includes("greet"))), {
      timeout: 10000,
      message: "server completion",
      detail: () => text(".cm-tooltip-autocomplete"),
    });
    // CodeMirror ignores accept keys briefly after the list changes.
    await sleep(400);
    await press(Key.Enter);
    await type("('z');");
    await eventually(async () => (await editorText()).includes("greet('z');"), { message: "completion applied", detail: editorText });
    await sleep(1000);
    assert.equal(await problemCounts(), "0,0", "the completed call is valid");

    // Go to definition (F12) opens util.ts.
    await press(Key.Ctrl, Key.Home);
    await press(Key.ArrowDown);
    await press(Key.ArrowDown);
    await press(Key.Home);
    for (let i = 0; i < 14; i++) await press(Key.ArrowRight); // inside "greet" on line 3
    await press(Key.F12);
    await eventually(async () => (await activeLabel()) === "util.ts", {
      timeout: 10000,
      message: "definition opened",
      detail: async () => [await activeLabel(), await text(".cm-activeLine"), await text(".cm-lsp-message"), await text(".dialog"), await text(".ui-toasts")],
    });

    // Rename (F2) changes both files and leaves them unsaved.
    await sleep(300);
    await press(Key.F2);
    const input = await browser.$(".dialog__input");
    await input.waitForDisplayed();
    assert.equal(await input.getValue(), "greet");
    await press(Key.Ctrl, "a");
    await type("welcome");
    await press(Key.Enter);
    await eventually(async () => (await editorText()).includes("export function welcome("), { timeout: 10000, message: "util.ts renamed", detail: editorText });
    await browser.$(".tab[data-tab-id='m']").click();
    await eventually(async () => {
      const t = await editorText();
      return t.includes('import { welcome } from "./util"') && t.includes("console.log(welcome(\"b\"), n)") && t.includes("welcome('z')");
    }, { message: "main.ts renamed", detail: editorText });
    assert.ok(h.read("main.ts").includes("greet"), "rename does not save");
    assert.ok(h.read("util.ts").includes("greet"), "rename does not save");
    assert.equal(await browser.execute(() => document.querySelectorAll(".tab.is-dirty").length), 2);
    await sleep(800);
    assert.equal(await problemCounts(), "0,0", "renamed code type-checks");

    // Stop from the status bar.
    await browser.$("[data-lsp-status]").click();
    await browser.$(".dialog").waitForDisplayed();
    assert.ok(await clickDialogButton("Stop"));
    await eventually(async () => (await lspStatus()) === "stopped", { timeout: 10000, message: "server stopped", detail: lspStatus });
  });

  test("auto-start setting, workspace symbols and a crashed server", async () => {
    h.seedSettings({
      "lsp.autoStart": true,
      "lsp.servers": JSON.stringify({ typescript: { command: TSLS, initializationOptions: { tsserver: { path: TSSERVER } } } }),
    });
    h.seedSession({
      workspace: { root: h.ws, expanded: [h.ws] },
      docs: [{ id: "m", path: h.path("main.ts"), untitledIndex: null, pinned: false, selection: null, scrollTop: 0, languageId: "TypeScript" }],
      activeId: "m",
    });
    browser = await h.launch();
    await eventually(async () => (await lspStatus()) === "running", { timeout: 20000, message: "auto-started", detail: lspStatus });

    // Workspace symbols (Ctrl+T).
    await press(Key.Ctrl, "t");
    await browser.$(".ui-picker__input").waitForDisplayed();
    await type("onlyInUtil");
    await eventually(() => browser.execute(() => [...document.querySelectorAll(".ui-picker__row")].some((r) => r.textContent.includes("onlyInUtil") && r.textContent.includes("util.ts"))), {
      timeout: 15000,
      message: "workspace symbol",
      detail: () => text(".ui-picker"),
    });
    const picked = await browser.execute(() => {
      const row = [...document.querySelectorAll(".ui-picker__row")].find((r) => r.textContent.includes("onlyInUtil") && r.textContent.includes("util.ts"));
      row?.click();
      return !!row;
    });
    assert.ok(picked);
    await eventually(async () => (await activeLabel()) === "util.ts", { message: "symbol opened", detail: activeLabel });
    await eventually(async () => ((await text(".cm-activeLine")) ?? "").includes("onlyInUtil"), { message: "cursor on the symbol", detail: () => text(".cm-activeLine") });

    // The server process dies: Saras reports it and offers a restart.
    execFileSync("pkill", ["-f", "typescript-language-server/lib/cli.mjs"]);
    await eventually(async () => (await lspStatus()) === "failed", { timeout: 10000, message: "failure shown", detail: lspStatus });
    assert.match((await text(".ui-toasts")) ?? "", /stopped/);
    await browser.$("[data-lsp-status]").click();
    await browser.$(".dialog").waitForDisplayed();
    assert.ok(await clickDialogButton("Start"));
    await eventually(async () => (await lspStatus()) === "running", { timeout: 20000, message: "restarted", detail: lspStatus });
  });
});
