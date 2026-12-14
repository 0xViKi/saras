import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { after, afterEach, before, describe, test } from "node:test";
import { Key } from "webdriverio";
import { eventually, Harness, sleep } from "../harness.mjs";

/** Phase 4: Mermaid previews, Markdown embedding, the Excalidraw
 *  whiteboard, templates, conversion and export. */

const h = new Harness();
let browser;

const FLOW = "flowchart TD\n  A[Start] --> B{Ok?}\n  B -->|yes| C[Done]\n  B -->|no| A\n";
const rect = (id, x, y) => ({
  id, type: "rectangle", x, y, width: 200, height: 100, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "#a5d8ff", fillStyle: "solid",
  strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: 1, version: 1,
  versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false,
});
const BOARD = JSON.stringify({ type: "excalidraw", version: 2, source: "test", elements: [rect("r1", 100, 100)], appState: { viewBackgroundColor: "#ffffff" }, files: {} }, null, 2);

const hasXdotool = spawnSync("sh", ["-c", "command -v xdotool"]).status === 0;

const press = (...keys) => browser.keys(keys);
const type = async (s) => {
  for (const ch of s) await browser.keys(ch);
};
const exists = (sel) => browser.execute((s) => !!document.querySelector(s), sel);
const text = (sel) => browser.execute((s) => document.querySelector(s)?.textContent ?? null, sel);
const palette = async (title) => {
  await press(Key.F1);
  await browser.$(".ui-picker__input").waitForDisplayed();
  await type(title);
  await sleep(300);
  await press(Key.Enter);
};
const focusEditor = () =>
  browser.execute(() => {
    const el = [...document.querySelectorAll(".cm-content")].find((e) => e.getClientRects().length && e.closest(".editor-group.is-active")) ?? [...document.querySelectorAll(".cm-content")].find((e) => e.getClientRects().length);
    el.focus();
    return true;
  });
const tab = async (label) => (await browser.$(`//*[contains(@class,'tab__label') and text()='${label}']`)).click();
const activeLabel = () => text(".editor-group.is-active .tab.is-active .tab__label, .tab.is-active .tab__label");
const dirty = (label) => browser.execute((l) => [...document.querySelectorAll(".tab")].some((t) => t.querySelector(".tab__label")?.textContent === l && t.className.includes("dirty")), label);
const doc = (id, rel, languageId) => ({ id, path: h.path(rel), untitledIndex: null, pinned: false, selection: null, scrollTop: 0, languageId });

/** Answer the native save dialog with `path` (GTK, via xdotool). */
async function answerSaveDialog(path) {
  const env = { ...process.env, DISPLAY: h.env.DISPLAY };
  let win = "";
  for (let i = 0; i < 40 && !win; i++) {
    const r = spawnSync("xdotool", ["search", "--onlyvisible", "--name", "^Export$"], { env, encoding: "utf8" });
    win = r.stdout.trim().split("\n").filter(Boolean).pop() ?? "";
    if (!win) await sleep(250);
  }
  assert.ok(win, "the save dialog opened");
  await sleep(600);
  // No window manager runs under Xvfb: focus the dialog, then type into
  // it with real (XTEST) key events, which GTK accepts.
  execFileSync("xdotool", ["windowfocus", "--sync", win], { env });
  execFileSync("xdotool", ["key", "ctrl+a"], { env });
  execFileSync("xdotool", ["type", "--delay", "5", path], { env });
  await sleep(200);
  execFileSync("xdotool", ["key", "Return"], { env });
}

before(async () => {
  h.writeWorkspace({
    "flow.mmd": FLOW,
    "board.excalidraw": BOARD,
    "broken.excalidraw": "{ not json",
    "notes.md": "# Notes\n\n```mermaid\nsequenceDiagram\n  Alice->>Bob: Hi\n```\n\n![flow](flow.mmd)\n\n![board](board.excalidraw)\n\n![bad](../outside.mmd)\n",
  });
  await h.start();
});

afterEach(async () => {
  await h.quit({ settle: 300 });
});

after(async () => {
  await h.stop();
});

describe("Mermaid", () => {
  test("previews a diagram, reports syntax errors with their line, and exports SVG, PNG and PDF", async () => {
    h.seedSettings({});
    h.seedSession({ workspace: { root: h.ws, expanded: [h.ws] }, docs: [doc("f", "flow.mmd", "Mermaid")], activeId: "f" });
    browser = await h.launch();
    await focusEditor();
    await palette("Open Diagram Preview to the Side");
    await eventually(() => exists("[data-mermaid-svg] svg"), { timeout: 20000, message: "diagram rendered" });
    assert.match(await text("[data-mermaid-svg]"), /Start/);

    // Break line 2 and fix it again.
    await tab("flow.mmd");
    await focusEditor();
    await press(Key.Ctrl, Key.End);
    await type("  C --> ((");
    await eventually(() => exists("[data-mermaid-error]"), { timeout: 10000, message: "syntax error shown" });
    assert.match(await text("[data-mermaid-error]"), /line 5/i);
    assert.ok(await exists("[data-mermaid-svg] svg"), "the last good diagram stays visible");
    for (let i = 0; i < 10; i++) await press(Key.Backspace);
    await eventually(async () => !(await exists("[data-mermaid-error]")), { timeout: 10000, message: "error cleared" });

    if (!hasXdotool) return;
    for (const fmt of ["svg", "png", "pdf"]) {
      const target = h.path(`flow-export.${fmt}`);
      await (await browser.$(`[data-mermaid-export="${fmt}"]`)).click();
      await answerSaveDialog(target);
      await eventually(() => existsSync(target), { timeout: 15000, message: `${fmt} written` });
      await sleep(300);
      const bytes = readFileSync(target);
      if (fmt === "svg") assert.match(bytes.toString("utf8"), /^<svg[^>]*xmlns="http:\/\/www.w3.org\/2000\/svg"/);
      if (fmt === "png") assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
      if (fmt === "pdf") assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");
    }
  });

  test("Markdown previews draw Mermaid blocks and linked diagram files", async () => {
    h.seedSettings({});
    h.seedSession({ workspace: { root: h.ws, expanded: [h.ws] }, docs: [doc("n", "notes.md", "Markdown")], activeId: "n" });
    browser = await h.launch();
    await focusEditor();
    await palette("Open Preview to the Side");
    const states = () => browser.execute(() => [...document.querySelectorAll(".md-diagram__render")].map((e) => (e.classList.contains("is-error") ? `error:${e.textContent}` : e.querySelector("svg") ? "svg" : "empty")));
    await eventually(async () => (await states()).length === 4, { timeout: 20000, message: "four diagrams", detail: states });
    const [block, mmd, board, outside] = await states();
    assert.equal(block, "svg");
    assert.equal(mmd, "svg");
    assert.equal(board, "svg");
    assert.match(outside, /outside the open folder/);
  });

  test("templates and conversion to a whiteboard", async () => {
    h.seedSettings({});
    h.seedSession({ workspace: { root: h.ws, expanded: [h.ws] }, docs: [doc("f", "flow.mmd", "Mermaid")], activeId: "f" });
    browser = await h.launch();

    await palette("New Diagram from Template");
    await type("Sequence diagram Mermaid");
    await sleep(300);
    await press(Key.Enter);
    await eventually(() => exists("[data-mermaid-svg] svg"), { timeout: 20000, message: "template preview" });
    assert.match(await text("[data-mermaid-svg]"), /Database/);

    await tab("flow.mmd");
    await focusEditor();
    await palette("Convert Mermaid to Whiteboard");
    await eventually(() => exists("[data-whiteboard] .excalidraw canvas"), { timeout: 20000, message: "whiteboard opened" });
    const scene = await browser.execute(() => {
      const view = [...document.querySelectorAll("[data-whiteboard]")].find((e) => e.getClientRects().length);
      return view?.getAttribute("data-whiteboard");
    });
    assert.ok(scene, "a whiteboard document");
  });
});

describe("Whiteboard", () => {
  test("opens without changes, edits write back to the file, and text view shows the JSON", async () => {
    h.seedSettings({});
    h.seedSession({ workspace: { root: h.ws, expanded: [h.ws] }, docs: [doc("b", "board.excalidraw", "Excalidraw"), doc("x", "broken.excalidraw", "Excalidraw")], activeId: "b" });
    browser = await h.launch();
    const canvas = await browser.$("[data-whiteboard] .excalidraw canvas.interactive");
    await canvas.waitForExist({ timeout: 20000 });
    await sleep(1500);
    assert.equal(await dirty("board.excalidraw"), false, "opening does not modify the drawing");

    // Changing the tool is not a change to the drawing.
    await canvas.click();
    await press("r");
    await press("v");
    await sleep(800);
    assert.equal(await dirty("board.excalidraw"), false, "switching tools does not modify the drawing");

    // Paste text onto the canvas: Excalidraw adds a text element.
    // (WebKitGTK's WebDriver cannot drag on the canvas.)
    await browser.execute(() => {
      const data = new DataTransfer();
      data.setData("text/plain", "Pasted note");
      const target = document.querySelector("[data-whiteboard] .excalidraw canvas.interactive");
  // Excalidraw pastes at the last pointer position, which must be on the canvas.
  const r = target.getBoundingClientRect();
  const at = { clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, bubbles: true };
  target.dispatchEvent(new PointerEvent("pointermove", at));
      target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await eventually(() => dirty("board.excalidraw"), { timeout: 5000, message: "the paste marks the file modified" });
    await press(Key.Escape);
    await press(Key.Ctrl, "s");
    await eventually(async () => JSON.parse(readFileSync(h.path("board.excalidraw"), "utf8")).elements.filter((e) => !e.isDeleted).length === 2, {
      timeout: 8000,
      message: "saved with the new rectangle",
      detail: () => readFileSync(h.path("board.excalidraw"), "utf8").slice(0, 300),
    });
    const saved = JSON.parse(readFileSync(h.path("board.excalidraw"), "utf8"));
    assert.equal(saved.type, "excalidraw");
    assert.ok(saved.elements.some((e) => e.type === "text" && e.text === "Pasted note"));

    // The same document as text.
    await (await browser.$("[data-whiteboard-as-text]")).click();
    await eventually(() => browser.execute(() => /"type": "excalidraw"/.test([...document.querySelectorAll(".cm-content")].find((e) => e.getClientRects().length)?.textContent ?? "")), { message: "JSON shown" });

    // A broken file explains itself and offers the text view.
    await tab("broken.excalidraw");
    await eventually(() => exists("[data-whiteboard-error]"), { message: "error shown" });
    assert.match(await text("[data-whiteboard-error]"), /not valid JSON/);
    assert.equal(await dirty("broken.excalidraw"), false);
  });

  test("whiteboard templates", async () => {
    h.seedSettings({});
    h.seedSession({ workspace: { root: h.ws, expanded: [h.ws] }, docs: [], activeId: null });
    browser = await h.launch();
    const labels = ["Flowchart", "Fishbone", "Mind map", "Sequence diagram", "Architecture", "Network", "UML class", "Entity relationship", "Data flow", "Threat model"];
    for (const label of labels) {
      await palette("New Diagram from Template");
      await type(`${label} Whiteboard`);
      await sleep(300);
      await press(Key.Enter);
      await eventually(() => exists("[data-whiteboard] .excalidraw canvas"), { timeout: 20000, message: `${label} opened` });
    }
    const untitled = await browser.execute(() => [...document.querySelectorAll(".tab .tab__label")].filter((t) => /^Untitled-/.test(t.textContent)).length);
    assert.equal(untitled, labels.length, "one new whiteboard per template");
  });
});
