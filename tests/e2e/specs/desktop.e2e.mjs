import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { after, afterEach, before, describe, test } from "node:test";
import { Key } from "webdriverio";
import { eventually, Harness, sleep } from "../harness.mjs";

const h = new Harness();
let browser;

const tab = (title) => browser.$(`//div[@role="tab"][.//span[contains(@class,"tab__label") and normalize-space()="${title}"]]`);
const treeRow = (name) => browser.$(`//div[@role="treeitem"][.//span[contains(@class,"tree-row__name") and normalize-space()="${name}"]]`);
const editorText = () => browser.execute(() => document.querySelector(".cm-content")?.textContent ?? "");
const activeTabTitle = () => browser.execute(() => document.querySelector('[role="tab"][aria-selected="true"] .tab__label')?.textContent);
const press = (...keys) => browser.keys(keys);

before(async () => {
  h.writeWorkspace({
    "src/main.rs": 'fn main() {\n    println!("hi");\n}\n',
    "notes/crlf.txt": "alpha\r\nbeta\r\n",
    "README.md": "# Readme\n",
  });
  await h.start();
});

afterEach(async () => {
  // Close the app even when a test failed, so the next one can start.
  await h.quit({ settle: 300 });
});

after(async () => {
  await h.stop();
});

describe("desktop application", () => {
  test("first start shows the welcome screen", async () => {
    browser = await h.launch();
    await browser.$(".welcome").waitForDisplayed();
    assert.match(await browser.$(".welcome__title").getText(), /Saras/);
    await h.quit({ settle: 300 });
  });

  test("restores a session, edits and saves preserving CRLF line endings", async () => {
    h.seedSession({
      workspace: { root: h.ws, expanded: [h.ws, h.path("notes")] },
      docs: [{ id: "a", path: h.path("notes/crlf.txt"), untitledIndex: null, languageId: "Plain Text", pinned: false, selection: null, scrollTop: 0 }],
      activeId: "a",
    });
    browser = await h.launch();
    await tab("crlf.txt").waitForExist();
    await treeRow("crlf.txt").waitForExist();
    assert.equal(await activeTabTitle(), "crlf.txt");
    assert.match(await browser.$(".status-bar").getText(), /CRLF/);

    await browser.$(".cm-content").click();
    await press(Key.Ctrl, Key.End);
    // WebKitWebDriver drops repeated identical keystrokes, so typed test
    // strings avoid doubled characters.
    await browser.keys("delta");
    await eventually(async () => (await tab("crlf.txt").getAttribute("class")).includes("is-dirty"), { message: "dirty marker" });

    await press(Key.Ctrl, "s");
    await eventually(() => h.read("notes/crlf.txt") === "alpha\r\nbeta\r\ndelta", { message: "file saved with CRLF" });
    await eventually(async () => !(await tab("crlf.txt").getAttribute("class")).includes("is-dirty"), { message: "clean after save" });
    await h.quit();
  });

  test("opens files from the explorer and reloads clean files changed on disk", async () => {
    browser = await h.launch();
    await treeRow("src").waitForExist();
    await treeRow("src").click();
    await treeRow("main.rs").waitForExist();
    await treeRow("main.rs").click();
    await tab("main.rs").waitForExist();
    await eventually(async () => (await editorText()).includes('println!("hi")'), { message: "file content" });

    writeFileSync(h.path("src/main.rs"), 'fn main() {\n    println!("changed outside");\n}\n');
    await eventually(async () => (await editorText()).includes("changed outside"), { message: "external reload", timeout: 10000 });
    await h.quit();
  });

  test("flags a conflict instead of overwriting when a dirty file changes on disk", async () => {
    browser = await h.launch();
    await tab("main.rs").waitForExist();
    await tab("main.rs").click();
    await browser.$(".cm-content").click();
    await press(Key.Ctrl, Key.End);
    await browser.keys("# mine");
    await eventually(async () => (await tab("main.rs").getAttribute("class")).includes("is-dirty"), { message: "dirty" });

    writeFileSync(h.path("src/main.rs"), "// theirs\n");
    await browser.$(".ui-banner--warning").waitForDisplayed({ timeout: 10000 });
    assert.equal(h.read("src/main.rs"), "// theirs\n");

    // Saving now must ask before overwriting.
    await press(Key.Ctrl, "s");
    await browser.$('[role="dialog"]').waitForDisplayed();
    assert.match(await browser.$('[role="dialog"]').getText(), /changed by another program/);
    await browser.$('//button[normalize-space()="Cancel"]').click();
    assert.equal(h.read("src/main.rs"), "// theirs\n");

    await browser.$('//button[normalize-space()="Reload from Disk"]').click();
    await eventually(async () => (await editorText()).includes("// theirs"), { message: "reloaded" });
    await h.quit();
  });

  test("creates a file from the explorer", async () => {
    browser = await h.launch();
    await treeRow("README.md").waitForExist();
    await browser.$(".explorer__tree").click();
    await browser.execute(() => {
      // Hover reveals the header actions; click the New File button directly.
      document.querySelector('.explorer__root-actions [aria-label="New File"]')?.click();
    });
    const input = await browser.$(".explorer__input");
    await input.waitForDisplayed();
    await input.setValue("docs/new-note.md");
    await press(Key.Enter);
    await eventually(() => existsSync(h.path("docs/new-note.md")), { message: "file created" });
    await tab("new-note.md").waitForExist();
    await h.quit();
  });

  test("asks before closing a tab with unsaved changes", async () => {
    browser = await h.launch();
    await press(Key.Ctrl, "n");
    await tab("Untitled-1").waitForExist();
    await browser.$(".cm-content").click();
    await browser.keys("scratch");
    await eventually(async () => (await tab("Untitled-1").getAttribute("class")).includes("is-dirty"), { message: "dirty" });
    await press(Key.Ctrl, "w");
    await browser.$('[role="dialog"]').waitForDisplayed();
    await browser.$(`//button[normalize-space()="Don't Save"]`).click();
    await eventually(async () => !(await tab("Untitled-1").isExisting()), { message: "tab closed" });
    await h.quit();
  });

  test("recovers unsaved text after a crash", async () => {
    h.seedSession(
      { workspace: { root: h.ws, expanded: [h.ws] }, docs: [], activeId: null },
      [{ docId: "lost", content: "survived the crash", meta: { languageId: "Plain Text", untitledIndex: 7 } }],
    );
    browser = await h.launch();
    await tab("Untitled-7").waitForExist();
    await eventually(async () => (await editorText()).includes("survived the crash"), { message: "recovered text" });
    assert.ok((await tab("Untitled-7").getAttribute("class")).includes("is-dirty"));
    await h.quit();
  });

  test("switches theme from settings and applies it immediately", async () => {
    browser = await h.launch();
    const bg = () => browser.execute(() => getComputedStyle(document.documentElement).getPropertyValue("--editor-background").trim());
    const before = await bg();
    await press(Key.Ctrl, ",");
    await browser.$(".settings").waitForDisplayed();
    await browser.$('//button[contains(@class,"theme-card")][.//text()[normalize-space()="Ember"]]').click();
    await eventually(async () => (await bg()) !== before, { message: "theme applied" });
    assert.equal(await bg(), "#14110f");
    await press(Key.Escape);
    await sleep(400);
    await h.quit();

    // Persisted across restarts.
    browser = await h.launch();
    await eventually(async () => (await bg()) === "#14110f", { message: "theme restored" });
    await h.quit({ settle: 200 });
  });
});
