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

before(async () => {
  h.writeWorkspace({
    "notes.txt": "hello\n",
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
