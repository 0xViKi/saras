import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { Key } from "webdriverio";
import { eventually, Harness } from "../harness.mjs";

/** Phase 3: terminal and developer tools. */

const h = new Harness();
let browser;

const press = (...keys) => browser.keys(keys);
/** Type text one key at a time (WebDriver drops repeated keys sent together). */
const type = async (text) => {
  for (const ch of text) await browser.keys(ch);
};
const terminalText = (n = 0) =>
  browser.execute((i) => document.querySelectorAll(".terminal-pane")[i]?.querySelector(".xterm-rows")?.textContent ?? null, n);
const paneCount = () => browser.execute(() => document.querySelectorAll(".terminal-view__tab:not([hidden]) .terminal-pane").length);

const BIG_LINES = 60000;
const bigText = () => Array.from({ length: BIG_LINES }, (_, i) => (i === 41234 ? `row ${i} needle here` : `row ${i} lorem ipsum dolor sit amet`)).join("\n") + "\n";

before(async () => {
  h.writeWorkspace({
    "notes.txt": "hello\n",
    "big.log": bigText(),
    "blob.bin": Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00, 0x00, 0x00, 0x41, 0x42, 0x43, 0xff, 0x10, 0x20, 0x30]),
  });
  await h.start();
});

beforeEach(() => {
  h.seedSettings({});
});

afterEach(async () => {
  await h.quit({ settle: 300 });
});

after(async () => {
  await h.stop();
});

function seed(docs = [], extra = {}) {
  h.seedSession({
    workspace: { root: h.ws, expanded: [h.ws] },
    docs: docs.map((d) => ({ untitledIndex: null, pinned: false, selection: null, scrollTop: 0, languageId: "Plain Text", ...d })),
    activeId: docs[0]?.id ?? null,
    ...extra,
  });
}

describe("terminal", () => {
  test("runs a shell in the workspace, keeps shell keys, splits and closes on exit", async () => {
    seed([{ id: "n", path: h.path("notes.txt") }]);
    browser = await h.launch();
    await browser.$(".cm-content").waitForDisplayed();

    await press(Key.Ctrl, "`");
    await eventually(async () => await browser.$(".terminal-pane[data-status='running']").isExisting(), {
      message: "shell running",
    });
    await eventually(async () => await browser.execute(() => document.activeElement?.closest(".terminal-pane") != null), {
      message: "terminal focused",
    });

    await type("echo saras-$((40+2)); pwd");
    await press(Key.Enter);
    await eventually(async () => (await terminalText())?.includes("saras-42"), {
      message: "command output",
      detail: terminalText,
    });
    assert.ok((await terminalText()).includes(h.ws.split("/").pop()), "starts in the workspace folder");

    // Ctrl+W belongs to the shell (delete word), not to "close editor".
    await type("echo keep zzdrop");
    await press(Key.Ctrl, "w");
    await press(Key.Enter);
    await eventually(async () => ((await terminalText()) ?? "").split("keep").length >= 3, {
      message: "ctrl+w handled by the shell",
      detail: terminalText,
    });
    assert.equal(await browser.execute(() => document.querySelectorAll(".tab__label").length), 1, "editor tab still open");
    assert.ok(!(await terminalText()).includes("zzdrop"), "the word was deleted before running");

    // Split, then exit the second shell: its pane closes.
    await press(Key.Ctrl, Key.Shift, "5");
    await eventually(async () => (await paneCount()) === 2, { message: "split pane" });
    await eventually(async () => (await browser.$$(".terminal-pane[data-status='running']").length) === 2, { message: "second shell" });
    await type("exit");
    await press(Key.Enter);
    await eventually(async () => (await paneCount()) === 1, { message: "pane closed on exit" });

    // Toggle hides the panel while the terminal has focus.
    await browser.$(".terminal-pane").click();
    await press(Key.Ctrl, "`");
    await eventually(async () => !(await browser.$(".panel").isExisting()), { message: "panel hidden" });
    await press(Key.Ctrl, "`");
    await eventually(async () => await browser.$(".panel").isExisting(), { message: "panel shown again" });
    assert.ok((await terminalText()).includes("saras-42"), "terminal kept its contents");
  });
});

const visibleRows = () =>
  browser.execute(() => [...document.querySelectorAll(".large-row")].map((r) => [Number(r.dataset.line), r.querySelector(".large-row__text")?.textContent ?? ""]));

describe("large files", () => {
  test("opens a file over the limit in large-file mode, finds, edits and saves", async () => {
    h.seedSettings({ "files.editorSizeLimit": 1 });
    seed([{ id: "big", path: h.path("big.log") }]);
    browser = await h.launch();
    await eventually(async () => (await browser.$("[data-large-lines]").getText()) === `${(BIG_LINES + 1).toLocaleString("en-US")} lines`, {
      message: "indexed",
      detail: () => browser.$("[data-large-lines]").getText(),
    });
    const rows = await visibleRows();
    assert.deepEqual(rows[0], [1, "row 0 lorem ipsum dolor sit amet"]);

    // Go to line.
    await browser.$(".large-view").click();
    await press(Key.Ctrl, "g");
    await browser.$("input[aria-label^='Go to line']").setValue("30001");
    await press(Key.Enter);
    await eventually(async () => (await visibleRows()).some(([n, t]) => n === 30001 && t === "row 30000 lorem ipsum dolor sit amet"), {
      message: "line 30001 shown",
    });

    // Find.
    await press(Key.Ctrl, "f");
    await browser.$("input[aria-label='Find in large file']").setValue("needle");
    await press(Key.Enter);
    await eventually(async () => (await browser.$("[data-large-find-count]").getText()).includes("1 of 1 matches"), {
      message: "search result",
      detail: () => browser.$("[data-large-find-count]").getText(),
    });
    await eventually(async () => (await visibleRows()).some(([n]) => n === 41235), { message: "match revealed" });
    assert.equal(await browser.$(".large-row__match").getText(), "needle");
    await press(Key.Escape);

    // Edit the cursor line (the match) and save.
    await browser.$(".large-row[data-line='41235'] .large-row__no").click();
    await press(Key.Enter);
    const input = await browser.$("input.large-row__edit");
    await input.waitForDisplayed();
    // Element Clear blurs the input (which commits the edit), so select and type instead.
    await press(Key.Ctrl, "a");
    await browser.keys("EDITED LINE");
    await press(Key.Enter);
    await eventually(async () => (await browser.execute(() => document.querySelector(".tab.is-active")?.classList.contains("is-dirty"))) === true || (await browser.$(".tab.is-active .tab__dirty").isExisting()), {
      message: "dirty",
    });
    await press(Key.Ctrl, "s");
    await eventually(() => h.read("big.log").includes("EDITED LINE"), { message: "saved to disk", timeout: 15000 });
    const lines = h.read("big.log").split("\n");
    assert.equal(lines.length, BIG_LINES + 1);
    assert.equal(lines[41234], "EDITED LINE");
    assert.equal(lines[41233], "row 41233 lorem ipsum dolor sit amet");
    assert.equal(lines[41235], "row 41235 lorem ipsum dolor sit amet");
  });

  test("opens binary files in the hex viewer", async () => {
    seed([{ id: "bin", path: h.path("blob.bin") }]);
    browser = await h.launch();
    await eventually(async () => (await browser.$$(".hex-row").length) === 2, { message: "hex rows" });
    const first = await browser.execute(() => [...document.querySelectorAll(".hex-row")[0].querySelectorAll(".hex-cell")].map((c) => c.textContent));
    assert.deepEqual(first.slice(0, 4), ["7f", "45", "4c", "46"]);
    const ascii = await browser.execute(() => document.querySelector(".hex-row__ascii")?.textContent);
    assert.ok(ascii.startsWith("·ELF"), ascii);
    await browser.$(".hex-view").click();
    await press(Key.Ctrl, "g");
    await browser.$("input[aria-label^='Go to offset']").setValue("0xd");
    await press(Key.Enter);
    await eventually(async () => (await browser.$("[data-hex-offset]").getText()).startsWith("Offset 0xD (13)"), { message: "offset" });
    const inspector = await browser.execute(() => document.querySelector(".hex-inspector")?.textContent ?? "");
    assert.ok(inspector.includes("UInt8255"), inspector);
  });
});
