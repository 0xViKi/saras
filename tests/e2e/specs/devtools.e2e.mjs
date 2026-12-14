import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, afterEach, before, describe, test } from "node:test";
import { Key } from "webdriverio";
import { eventually, Harness, sleep } from "../harness.mjs";

/** Phase 3: developer tools, Markdown preview, snippets, comparison. */

const h = new Harness();
let browser;

const press = (...keys) => browser.keys(keys);
const type = async (text) => {
  for (const ch of text) await browser.keys(ch);
};
const text = (sel) => browser.execute((s) => document.querySelector(s)?.textContent ?? null, sel);
const value = (sel) => browser.execute((s) => document.querySelector(s)?.value ?? null, sel);
const activeLabel = () => text(".tab.is-active .tab__label");
const palette = async (title) => {
  await press(Key.F1);
  await browser.$(".ui-picker__input").waitForDisplayed();
  await type(title);
  await sleep(250);
  await press(Key.Enter);
};
/** Set a React-controlled input or textarea (typing into large text is slow). */
const setField = (sel, v) =>
  browser.execute(
    (s, val) => {
      const el = document.querySelector(s);
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(el, val);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    },
    sel,
    v,
  );
/** Focus the visible editor in the active group (several may be mounted). */
const focusEditor = () =>
  browser.execute(() => {
    const el = [...document.querySelectorAll(".cm-content")].find((e) => e.getClientRects().length && e.closest(".editor-group.is-active")) ?? [...document.querySelectorAll(".cm-content")].find((e) => e.getClientRects().length);
    if (!el) throw new Error([...document.querySelectorAll(".cm-content")].map((e) => e.getClientRects().length + ":" + e.closest(".editor-group")?.className).join(" | "));
    el.focus();
    return true;
  });
const doc = (id, rel, languageId) => ({ id, path: h.path(rel), untitledIndex: null, pinned: false, selection: null, scrollTop: 0, languageId });

const FILE = "data.bin.txt";
const FILE_TEXT = "hash me\n".repeat(50000);

before(async () => {
  h.writeWorkspace({ "README.md": "# Hello\n\nSome *text*.\n", "a.js": "const x = 1;\n", "data.json": '{"name":"saras","tags":["a","b"],"deep":{"n":42}}', [FILE]: FILE_TEXT });
  await h.start();
});

afterEach(async () => {
  await h.quit({ settle: 300 });
});

after(async () => {
  await h.stop();
});

describe("developer tools", () => {
  test("encode, hash text and files, catch runaway regexes", async () => {
    h.seedSettings({});
    h.seedSession({ workspace: { root: h.ws, expanded: [h.ws] }, docs: [doc("f", FILE, "Plain Text")], activeId: "f" });
    browser = await h.launch();

    await palette("Encode / Decode");
    await browser.$("[data-codec-input]").waitForDisplayed();
    await setField("[data-codec-input]", "héllo");
    await eventually(async () => (await value("[data-codec-output]")) === "aMOpbGxv", { message: "base64" });
    await browser.execute(() => [...document.querySelectorAll(".tool__segmented button")].find((b) => b.textContent === "Decode").click());
    await setField("[data-codec-input]", "%%%");
    await eventually(async () => /not Base64/.test((await text(".tool__error")) ?? ""), { message: "decode error" });

    // Input survives switching away and back.
    await browser.$(".tab[data-tab-id='f']").click();
    await browser.$(".tab:not([data-tab-id='f'])").click();
    await eventually(async () => (await value("[data-codec-input]")) === "%%%", { message: "state kept", detail: () => browser.execute(() => [...document.querySelectorAll(".tab")].map((t) => t.dataset.tabId + ":" + t.className + ":" + t.textContent).join(" | ") + " input=" + document.querySelector("[data-codec-input]")?.value) });

    // Hash text, then the active file (streamed natively).
    await browser.execute(() => {
      const sel = document.querySelector(".tool__switch");
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(sel, "hash");
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await browser.$("[data-hash-input]").waitForDisplayed();
    await setField("[data-hash-input]", "abc");
    await browser.$("[data-algorithm='md5']").click();
    await eventually(async () => ((await text("[data-hash='sha256']")) ?? "").includes("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"), { message: "sha256" });
    assert.match(await text("[data-hash='md5']"), /900150983cd24fb0d6963f7d28e17f72.*|not for security/);
    assert.match(await text("[data-hash='md5'] th"), /not for security/);
    await setField("[data-hash-expected]", "SHA256: BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD");
    await eventually(async () => (await browser.execute(() => document.querySelector("[data-hash-match]")?.dataset.hashMatch)) === "yes", { message: "compare" });

    await browser.execute(() => [...document.querySelectorAll(".tool__segmented button")].find((b) => b.textContent === "File").click());
    await browser.$("[data-hash-active]").click();
    const expected = createHash("sha256").update(FILE_TEXT).digest("hex");
    await eventually(async () => ((await text("[data-hash='sha256']")) ?? "").includes(expected), { timeout: 15000, message: "file sha256", detail: () => text("[data-hash-results]") });

    // A catastrophic pattern is stopped and the UI keeps working.
    await palette("Regex Tester");
    await browser.$("[data-regex-pattern]").waitForDisplayed();
    await setField("[data-regex-text]", "a".repeat(60) + "!");
    await setField("[data-regex-pattern]", "(a+)+$");
    // WebKit's engine gives up on its own after about a second and reports no
    // match; engines without a limit hit the 2 s worker timeout instead.
    await eventually(
      async () => /Stopped after 2 seconds/.test((await text("[data-regex-error]")) ?? "") || /Slow match/.test((await text("[data-regex-warning]")) ?? ""),
      { timeout: 10000, message: "regex stopped", detail: () => text(".tool") },
    );
    await setField("[data-regex-pattern]", "a{3}");
    await eventually(async () => (await browser.execute(() => document.querySelectorAll("[data-regex-matches] tbody tr").length)) === 20 && !(await browser.execute(() => !!document.querySelector("[data-regex-warning]"))), {
      timeout: 8000,
      message: "regex works again",
    });
  });

  test("Markdown preview follows edits; user snippets complete; compare with saved", async () => {
    h.seedSettings({});
    h.seedSession({ workspace: { root: h.ws, expanded: [h.ws] }, docs: [doc("m", "README.md", "Markdown"), doc("j", "a.js", "JavaScript")], activeId: "m" });
    browser = await h.launch();
    await focusEditor();
    await palette("Open Preview to the Side");
    await eventually(async () => ((await text("[data-md-preview] h1")) ?? "") === "Hello", { message: "preview" });
    assert.equal(await browser.execute(() => document.querySelector("[data-md-preview] em")?.textContent), "text");
    // Edit the source; the preview follows.
    await browser.$(".tab[data-tab-id='m']").click();
    await sleep(200);
    await focusEditor();
    await press(Key.Ctrl, Key.End);
    await type("\n## Added");
    await eventually(async () => (await text("[data-md-preview] h2")) === "Added", { message: "preview updated" });

    // Compare with saved shows the unsaved change.
    await palette("Compare Active File with Saved");
    await eventually(async () => /Saved ↔ Editor/.test((await activeLabel()) ?? ""), { message: "diff opened", detail: activeLabel });

    // Create a snippet and use it from completion.
    await palette("Manage Snippets");
    await browser.$(".tool__controls button").click();
    await setField("[data-snippet-prefix]", "hey");
    await setField("[data-snippet-body]", "hello ${1:name}!");
    await browser.execute(() => [...document.querySelectorAll(".tool button")].find((b) => b.textContent === "Save").click());
    await eventually(() => browser.execute(() => !!document.querySelector("[data-snippet='hey']")), { message: "snippet listed" });
    await browser.$(".tab[data-tab-id='j']").click();
    await sleep(200);
    await focusEditor();
    await press(Key.Ctrl, Key.End);
    await type("hey");
    await eventually(() => browser.execute(() => [...document.querySelectorAll(".cm-tooltip-autocomplete li")].some((li) => li.textContent.includes("hey"))), { message: "snippet offered" });
    await sleep(300);
    await press(Key.Enter);
    await type("Ann");
    await eventually(async () => (await browser.execute(() => [...document.querySelectorAll(".cm-editor")].filter((e) => e.getClientRects().length).map((e) => e.textContent).join())).includes("hello Ann!"), {
      message: "snippet expanded",
    });
    // Snippets persist.
    await sleep(600);
    const stored = h.db().prepare("SELECT json FROM settings WHERE scope = 'snippets'").get();
    assert.match(stored.json, /"prefix":"hey"/);
  });

  test("JSON viewer starts from the active JSON file and walks the tree", async () => {
    h.seedSettings({});
    h.seedSession({ workspace: { root: h.ws, expanded: [h.ws] }, docs: [doc("d", "data.json", "JSON")], activeId: "d" });
    browser = await h.launch();
    await focusEditor();
    await palette("JSON Viewer");
    await eventually(async () => ((await value("[data-json-input]")) ?? "").includes('"saras"'), { message: "prefilled" });
    await browser.execute(() => [...document.querySelectorAll(".tool button")].find((b) => b.textContent === "Expand all").click());
    await eventually(() => browser.execute(() => [...document.querySelectorAll("[data-json-row]")].some((r) => r.textContent.includes("42"))), {
      message: "tree rows",
      detail: () => text(".tool"),
    });
  });
});
