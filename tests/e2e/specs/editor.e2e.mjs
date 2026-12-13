import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { Key } from "webdriverio";
import { eventually, Harness } from "../harness.mjs";

/** Phase 2: editor groups, editing commands, keyboard profiles, search. */

const h = new Harness();
let browser;

const press = (...keys) => browser.keys(keys);
const groupCount = () => browser.execute(() => document.querySelectorAll(".editor-group").length);
/** Text of the editor in the n-th group (0-based). */
const groupText = (n) =>
  browser.execute((i) => document.querySelectorAll(".editor-group")[i]?.querySelector(".cm-content")?.textContent ?? null, n);
const groupTabs = (n) =>
  browser.execute(
    (i) => [...(document.querySelectorAll(".editor-group")[i]?.querySelectorAll(".tab__label") ?? [])].map((e) => e.textContent),
    n,
  );
const runCommand = async (title) => {
  await press(Key.Ctrl, Key.Shift, "p");
  const input = await browser.$(".ui-picker__input");
  await input.waitForDisplayed();
  await input.setValue(title);
  await browser.$(".ui-picker__row.is-active").waitForExist();
  await press(Key.Enter);
};

before(async () => {
  h.writeWorkspace({
    "lines.txt": "one\ntwo\nthree\n",
    "src/app.ts": "export const x = 1;\n",
    "find.txt": "one\ntwo\nthree\n",
    "vim.txt": "foo bar baz\n",
    "emacs.txt": "one\ntwo\n",
    "search/a.txt": "alpha needle\nbeta\n",
    "search/b.txt": "needle needle\n",
    "search/ignored/c.txt": "needle\n",
    "search/.gitignore": "ignored/\n",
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

function seed(docs, extra = {}) {
  h.seedSession({
    workspace: { root: h.ws, expanded: [h.ws] },
    docs: docs.map((d) => ({ untitledIndex: null, pinned: false, selection: null, scrollTop: 0, languageId: "Plain Text", ...d })),
    activeId: docs[0]?.id ?? null,
    ...extra,
  });
}

describe("editor", () => {
  test("splits an editor, keeps both views in sync and restores the groups", async () => {
    seed([{ id: "l", path: h.path("lines.txt") }]);
    browser = await h.launch();
    await eventually(async () => (await groupText(0))?.includes("three"), { message: "file open" });

    await browser.$(".cm-content").click();
    await press(Key.Ctrl, "\\");
    await eventually(async () => (await groupCount()) === 2, { message: "second group" });
    assert.deepEqual(await groupTabs(1), ["lines.txt"]);

    // Type in the new group; the first group shows the same text.
    await press(Key.Ctrl, Key.End);
    await browser.keys("four");
    await eventually(async () => (await groupText(0))?.includes("four"), { message: "edit mirrored to group 1" });

    // Closing the tab in one group does not prompt: the document is still
    // open in the other group.
    await press(Key.Ctrl, "w");
    await eventually(async () => (await groupCount()) === 1, { message: "empty group closed" });
    assert.equal(await browser.$(".ui-modal").isExisting(), false);
    assert.ok((await groupText(0)).includes("four"));

    // Split again and restart: both groups come back.
    await press(Key.Ctrl, "\\");
    await eventually(async () => (await groupCount()) === 2, { message: "split again" });
    await h.quit();
    browser = await h.launch();
    await eventually(async () => (await groupCount()) === 2, { message: "groups restored", timeout: 10000 });
    assert.deepEqual(await groupTabs(0), ["lines.txt"]);
    assert.deepEqual(await groupTabs(1), ["lines.txt"]);
    await eventually(async () => (await groupText(1))?.includes("four"), { message: "unsaved text restored" });
  });

  test("runs editing commands from the application keymap", async () => {
    seed([{ id: "l", path: h.path("lines.txt") }]);
    browser = await h.launch();
    await eventually(async () => (await groupText(0))?.includes("three"), { message: "file open" });
    await browser.$(".cm-content").click();
    await press(Key.Ctrl, Key.Home);
    // Alt+Down moves the first line below the second.
    await press(Key.Alt, Key.ArrowDown);
    await eventually(async () => (await groupText(0))?.startsWith("twoone"), { message: "line moved down" });
    // Ctrl+/ comments nothing in plain text (no comment syntax) but must not
    // throw; Ctrl+Shift+K deletes the line.
    await press(Key.Ctrl, Key.Shift, "k");
    await eventually(async () => (await groupText(0))?.startsWith("twothree"), { message: "line deleted" });
  });

  test("switches to vertical tabs without losing open editors", async () => {
    seed([
      { id: "l", path: h.path("lines.txt") },
      { id: "a", path: h.path("src/app.ts"), languageId: "TypeScript" },
    ]);
    browser = await h.launch();
    await eventually(async () => (await groupTabs(0)).length === 2, { message: "two tabs" });
    await runCommand("Toggle Vertical Tabs");
    await browser.$(".tab-bar--vertical").waitForExist();
    assert.deepEqual(await groupTabs(0), ["lines.txt", "app.ts"]);
    await runCommand("Toggle Vertical Tabs");
    await eventually(async () => !(await browser.$(".tab-bar--vertical").isExisting()), { message: "horizontal again" });
  });

  test("finds and replaces in a file with a match count, as one undo step", async () => {
    seed([{ id: "f", path: h.path("find.txt") }]);
    browser = await h.launch();
    await eventually(async () => (await groupText(0))?.includes("three"), { message: "file open" });
    await browser.$(".cm-content").click();
    await press(Key.Ctrl, "f");
    const find = await browser.$(".cm-saras-find [data-field=find]");
    await find.waitForDisplayed();
    await find.setValue("e");
    const count = () => browser.$(".cm-saras-find__count").getText();
    await eventually(async () => (await count()) === "? of 3", { message: "3 matches counted" });
    await press(Key.Enter);
    await eventually(async () => (await count()) === "1 of 3", { message: "first match selected" });
    // Alt+Up in the find field must not move editor lines.
    await press(Key.Alt, Key.ArrowUp);
    assert.ok((await groupText(0)).startsWith("onetwothree"));

    await press(Key.Ctrl, "h");
    const replace = await browser.$(".cm-saras-find [data-field=replace]");
    await replace.waitForDisplayed();
    await replace.setValue("E");
    await press(Key.Ctrl, Key.Alt, Key.Enter);
    await eventually(async () => (await groupText(0)) === "onEtwothrEE", { message: "replaced all", detail: () => groupText(0) });
    await press(Key.Escape);
    await eventually(async () => !(await browser.$(".cm-saras-find").isExisting()), { message: "panel closed" });
    await press(Key.Ctrl, "z");
    await eventually(async () => (await groupText(0)) === "onetwothree", { message: "one undo step" });
  });

  test("searches the workspace and replaces in open editors and on disk", async () => {
    seed([{ id: "a", path: h.path("search/a.txt") }]);
    browser = await h.launch();
    await eventually(async () => (await groupText(0))?.includes("alpha"), { message: "file open" });
    // Edit the open file without saving: search must see the edit.
    await browser.$(".cm-content").click();
    await press(Key.Ctrl, Key.End);
    // (WebDriver can drop a repeated key, so avoid "ee".) Search is
    // case-insensitive by default.
    await browser.keys("neEdle");
    await eventually(async () => (await groupText(0))?.endsWith("neEdle"), { message: "typed" });

    await press(Key.Ctrl, Key.Shift, "h");
    const input = await browser.$("[data-search-input]");
    await input.waitForDisplayed();
    await input.setValue("needle");
    const summary = () => browser.$(".search__summary").getText();
    await eventually(async () => (await summary()).startsWith("4 results in 2 files"), { message: "results (ignored folder skipped)" });

    await browser.$("input[aria-label=Replace]").setValue("pin");
    await eventually(async () => (await browser.$$(".search__replacement")).length > 0, { message: "replace preview" });
    await browser.$("[data-search-input]").click();
    await press(Key.Ctrl, Key.Alt, Key.Enter);
    await browser.$(".ui-modal").waitForDisplayed();
    assert.match(await browser.$(".ui-modal").getText(), /Replace 4 occurrences in 2 files/);
    await browser.$(`//div[contains(@class,"ui-modal")]//button[normalize-space()="Replace"]`).click();
    await eventually(async () => h.read("search/b.txt") === "pin pin\n", { message: "closed file rewritten" });
    await eventually(async () => (await groupText(0)) === "alpha pinbetapin", { message: "open file replaced in editor" });
    // The open file stays unsaved; the disk copy is untouched.
    assert.equal(h.read("search/a.txt"), "alpha needle\nbeta\n");
    assert.equal(h.read("search/ignored/c.txt"), "needle\n");
  });

  test("Vim profile: modal editing, mode indicator and :w", async () => {
    h.seedSettings({ "keyboard.profile": "vim" });
    seed([{ id: "v", path: h.path("vim.txt") }]);
    browser = await h.launch();
    await eventually(async () => (await groupText(0))?.includes("foo"), { message: "file open" });
    await browser.$(".cm-content").click();
    const mode = () => browser.$("[data-vim-mode]").getAttribute("data-vim-mode");
    await eventually(async () => (await mode()) === "NORMAL", { message: "normal mode", detail: mode });
    // The click may land on the empty last line: go to the top first.
    // (Keys in one array are all pressed before any is released, so a
    // repeated key would be lost: send them one by one.)
    for (const k of ["g", "g", "0", "d", "w"]) await browser.keys(k);
    await eventually(async () => (await groupText(0)) === "bar baz", { message: "dw", detail: () => groupText(0) });
    await browser.keys(["A"]);
    await eventually(async () => (await mode()) === "INSERT", { message: "insert mode" });
    await browser.keys("!");
    await press(Key.Escape);
    await eventually(async () => (await mode()) === "NORMAL", { message: "back to normal" });
    // Ctrl+V goes to Vim (block visual), not to the application.
    await press(Key.Ctrl, "v");
    await eventually(async () => (await mode()) === "VISUAL BLOCK", { message: "visual block", detail: mode });
    await press(Key.Escape);
    for (const k of [":", "w", Key.Enter]) await browser.keys(k);
    await eventually(async () => h.read("vim.txt") === "bar baz!\n", { message: ":w saved", detail: () => h.read("vim.txt") });
  });

  test("Emacs profile: kill, yank and C-x chords", async () => {
    h.seedSettings({ "keyboard.profile": "emacs" });
    seed([{ id: "e", path: h.path("emacs.txt") }]);
    browser = await h.launch();
    await eventually(async () => (await groupText(0))?.includes("two"), { message: "file open" });
    await browser.$(".cm-content").click();
    await press(Key.Ctrl, Key.Home);
    await press(Key.Ctrl, "k"); // kill "one"
    await press(Key.Ctrl, "k"); // kill the line break (appended)
    await eventually(async () => (await groupText(0)) === "two", { message: "killed line", detail: () => groupText(0) });
    await press(Key.Ctrl, "e");
    await press(Key.Ctrl, "y");
    await eventually(async () => (await groupText(0)) === "twoone", { message: "yanked", detail: () => groupText(0) });
    await press(Key.Ctrl, "x");
    await press(Key.Ctrl, "s");
    await eventually(async () => h.read("emacs.txt") === "twoone\n\n", { message: "C-x C-s saved", detail: () => h.read("emacs.txt") });
    await press(Key.Ctrl, "x");
    await press("3");
    await eventually(async () => (await groupCount()) === 2, { message: "C-x 3 split" });
  });

  test("keyboard shortcuts editor changes a binding that then works and persists", async () => {
    seed([{ id: "l", path: h.path("lines.txt") }]);
    browser = await h.launch();
    await eventually(async () => (await groupText(0)) !== null, { message: "file open" });
    await runCommand("Open Keyboard Shortcuts");
    const search = await browser.$("input[aria-label='Search keybindings']");
    await search.waitForDisplayed();
    await search.setValue("Toggle Vertical Tabs");
    const row = await browser.$("[data-command='workbench.toggleTabLayout']");
    await row.waitForExist();
    await row.moveTo();
    await row.$("button[aria-label='Add Keybinding']").click();
    await browser.$(".keybindings__recorder").waitForDisplayed();
    await press(Key.Ctrl, Key.Alt, "y");
    await press(Key.Enter);
    await eventually(async () => (await browser.execute(() => document.querySelector("[data-command='workbench.toggleTabLayout'] .keybindings__source")?.textContent)) === "User", { message: "binding saved", detail: () => browser.execute(() => [...document.querySelectorAll("[data-command='workbench.toggleTabLayout']")].map((r) => r.textContent)) });
    await press(Key.Escape);
    await eventually(async () => !(await browser.$(".keybindings").isExisting()), { message: "editor closed" });
    await browser.$(".cm-content").click();
    await press(Key.Ctrl, Key.Alt, "y");
    await browser.$(".tab-bar--vertical").waitForExist();
    await h.quit();
    browser = await h.launch();
    await eventually(async () => (await groupText(0)) !== null, { message: "reopened" });
    await browser.$(".cm-content").click();
    await press(Key.Ctrl, Key.Alt, "y");
    await eventually(async () => !(await browser.$(".tab-bar--vertical").isExisting()), { message: "binding persisted" });
  });

  test("workspace settings override user settings for that folder only", async () => {
    h.seedSettings({ "editor.tabSize": 8 });
    seed([{ id: "l", path: h.path("lines.txt") }]);
    browser = await h.launch();
    const indent = () => browser.execute(() => [...document.querySelectorAll(".status-bar__item")].map((e) => e.textContent).find((t) => /Spaces|Tab Size/.test(t ?? "")));
    await eventually(async () => (await indent()) === "Spaces: 8", { message: "user value", detail: indent });
    await runCommand("Open Settings");
    await browser.$("button=Editor").click();
    await browser.$("[role=tab][aria-selected=false]").click();
    const input = await browser.$("[data-setting='editor.tabSize'] input");
    await input.waitForDisplayed();
    await input.setValue("2");
    await press(Key.Enter);
    await eventually(async () => (await indent()) === "Spaces: 2", { message: "workspace value applied", detail: indent });
    await press(Key.Escape);
    await h.quit();
    browser = await h.launch();
    await eventually(async () => (await indent()) === "Spaces: 2", { message: "kept after restart", detail: indent });
    // The user value is unchanged.
    await runCommand("Open Settings");
    await browser.$("button=Editor").click();
    const userInput = await browser.$("[data-setting='editor.tabSize'] input");
    assert.equal(await userInput.getValue(), "8");
  });
});

