import assert from "node:assert/strict";
import { readFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, before, describe, test } from "node:test";
import { eventually, Harness } from "../harness.mjs";

const h = new Harness();
const perfLog = join(h.dir, "perf.log");
h.env.SARAS_PERF = perfLog;
let browser;

const tabTitles = () => browser.execute(() => [...document.querySelectorAll('[role="tab"] .tab__label')].map((e) => e.textContent));
const activeTabTitle = () => browser.execute(() => document.querySelector('[role="tab"][aria-selected="true"] .tab__label')?.textContent);
const editorText = () => browser.execute(() => document.querySelector(".editor-host:not([hidden]) .cm-content")?.textContent ?? "");
const toastText = () => browser.execute(() => document.querySelector(".ui-toasts")?.textContent ?? "");
const marks = () =>
  existsSync(perfLog)
    ? readFileSync(perfLog, "utf8")
        .trim()
        .split("\n")
        .map((l) => /^saras-perf pid=(\d+) mark=([a-z-]+) ms=(\d+\.\d)$/.exec(l))
    : [];

before(async () => {
  h.writeWorkspace({
    "proj/src/lib.rs": "pub fn secret_marker_fn() {}\n",
    "proj/README.md": "# Project\n",
    "solo.txt": "solo file contents\n",
  });
  await h.start();
});

afterEach(async () => {
  await h.quit({ settle: 300 });
});

after(async () => {
  await h.stop();
});

describe("command line and start-up timing", () => {
  test("opens files and folders named on the command line, refusing missing ones", async () => {
    browser = await h.launch({ args: [h.path("proj"), h.path("solo.txt"), h.path("proj/src/lib.rs"), h.path("nope.txt")] });
    await eventually(async () => (await tabTitles()).includes("lib.rs") && (await tabTitles()).includes("solo.txt"), { message: "tabs", detail: tabTitles });
    assert.equal(await activeTabTitle(), "lib.rs", "last file is active");
    await eventually(async () => (await editorText()).includes("secret_marker_fn"), { message: "content" });
    // The folder is the workspace.
    await browser.$('//div[@role="treeitem"][.//span[normalize-space()="README.md"]]').waitForExist();
    // The missing path is reported, not opened.
    await eventually(async () => (await toastText()).includes("nope.txt"), { message: "refused toast", detail: toastText });
    assert.ok(!(await tabTitles()).includes("nope.txt"));
  });

  test("the timing log records marks and times only", async () => {
    // Written by the previous launch.
    await eventually(() => marks().some((m) => m?.[2] === "files-painted"), { message: "files-painted mark", timeout: 15000 });
    const text = readFileSync(perfLog, "utf8");
    const lines = marks();
    assert.ok(lines.length > 0 && lines.every(Boolean), `every line is pid/mark/ms only:\n${text}`);
    const names = lines.map((m) => m[2]);
    for (const n of ["main", "setup", "page-load-started", "bootstrap", "first-paint", "ready", "files-painted"])
      assert.ok(names.includes(n), `${n} in ${names}`);
    const ms = Object.fromEntries(lines.map((m) => [m[2], Number(m[3])]));
    assert.equal(ms.main, 0);
    assert.ok(ms.setup <= ms.bootstrap && ms.bootstrap <= ms.ready && ms.ready <= ms["files-painted"], JSON.stringify(ms));
    // No paths, file names or contents.
    for (const leak of [h.dir, "solo", "lib.rs", "proj", "secret_marker_fn", "nope"]) assert.ok(!text.includes(leak), `log contains ${leak}`);
  });

  test("the front-end cannot write arbitrary text to the log", async () => {
    rmSync(perfLog, { force: true });
    browser = await h.launch();
    await eventually(() => marks().some((m) => m?.[2] === "ready"), { message: "ready mark", timeout: 15000 });
    const refused = await browser.execute(async () => {
      try {
        await window.__TAURI_INTERNALS__.invoke("perf_mark", { mark: "/home/user/secret.txt" });
        return false;
      } catch {
        return true;
      }
    });
    assert.ok(refused);
    // A native-only mark sent from the page is ignored.
    await browser.execute(() => window.__TAURI_INTERNALS__.invoke("perf_mark", { mark: "main" }));
    const names = marks().map((m) => m?.[2]);
    assert.equal(names.filter((n) => n === "main").length, 1);
    assert.ok(!readFileSync(perfLog, "utf8").includes("secret"));
    // No file on the command line: no files-painted mark.
    assert.ok(!names.includes("files-painted"));
  });
});
