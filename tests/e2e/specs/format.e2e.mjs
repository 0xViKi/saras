import assert from "node:assert/strict";
import { after, afterEach, before, describe, test } from "node:test";
import { Key } from "webdriverio";
import { eventually, Harness, sleep } from "../harness.mjs";

/** Phase 3: formatting and minification (in the formatting worker). */

const h = new Harness();
let browser;

const press = (...keys) => browser.keys(keys);
const type = async (text) => {
  for (const ch of text) await browser.keys(ch);
};
const editorText = () =>
  browser.execute(() =>
    [...document.querySelectorAll(".cm-editor")]
      .filter((e) => e.offsetParent !== null && !e.closest("[data-format-preview]"))
      .map((e) => [...e.querySelectorAll(".cm-line")].map((l) => l.textContent).join("\n"))
      .join("\n---\n"),
  );
const toasts = () => browser.execute(() => document.querySelector(".ui-toasts")?.textContent ?? "");
const palette = async (title) => {
  await press(Key.F1);
  await browser.$(".ui-picker__input").waitForDisplayed();
  await type(title);
  await sleep(200);
  await press(Key.Enter);
};
const doc = (id, path, languageId) => ({ id, path, untitledIndex: null, pinned: false, selection: null, scrollTop: 0, languageId });
const open = async (files, settings = {}) => {
  h.seedSettings(settings);
  h.seedSession({
    workspace: { root: h.ws, expanded: [h.ws] },
    docs: files.map(([id, rel, lang]) => doc(id, h.path(rel), lang)),
    activeId: files[0][0],
  });
  browser = await h.launch();
  await eventually(async () => (await editorText()).length > 0, { message: "editor shown" });
};

before(async () => {
  h.writeWorkspace({
    "messy.js": "const a={b:1,c:[1,2]}\nfunction f(x){return x*2}\n",
    "broken.js": "const = ;\n",
    "style.css": "a {\n  color: #ff0000;\n  margin: 0px;\n}\n\n/* note */\nb { padding: 0 }\n",
    "page.html": "<!-- comment -->\n<div>\n   <span>a</span>   <b>b</b>\n</div>\n",
    "data.json": '{\n  "a": 1,\n  "list": [1, 2]\n}\n',
    "save/x.ts": "let x:number=1\n",
    "save/.prettierrc": '{ "singleQuote": true, "semi": false }',
  });
  await h.start();
});

afterEach(async () => {
  await h.quit({ settle: 300 });
});

after(async () => {
  await h.stop();
});

describe("formatting", () => {
  test("formats with one undo step, keeps broken files unchanged", async () => {
    await open([
      ["m", "messy.js", "JavaScript"],
      ["b", "broken.js", "JavaScript"],
    ]);
    await browser.$(".cm-content").click();
    await press(Key.Shift, Key.Alt, "f");
    await eventually(async () => (await editorText()) === "const a = { b: 1, c: [1, 2] };\nfunction f(x) {\n    return x * 2;\n}\n", {
      timeout: 15000,
      message: "formatted",
      detail: editorText,
    });
    assert.equal(h.read("messy.js"), "const a={b:1,c:[1,2]}\nfunction f(x){return x*2}\n", "formatting does not save");
    await press(Key.Ctrl, "z");
    await eventually(async () => (await editorText()) === "const a={b:1,c:[1,2]}\nfunction f(x){return x*2}\n", { message: "one undo restores", detail: editorText });

    await browser.$(".tab[data-tab-id='b']").click();
    await browser.$(".cm-content").click();
    await press(Key.Shift, Key.Alt, "f");
    await eventually(async () => /syntax error/.test(await toasts()), { timeout: 15000, message: "syntax error reported", detail: toasts });
    assert.equal(await editorText(), "const = ;\n");
  });

  test("minifies CSS, HTML and JSON after a preview", async () => {
    await open([
      ["c", "style.css", "CSS"],
      ["h", "page.html", "HTML"],
      ["j", "data.json", "JSON"],
    ]);
    await palette("Minify Document");
    await browser.$("[data-format-preview] .cm-mergeView").waitForDisplayed({ timeout: 15000 });
    // Cancel leaves the document alone.
    await press(Key.Escape);
    await sleep(300);
    assert.ok((await editorText()).includes("color: #ff0000;"));

    await palette("Minify Document");
    await browser.$("[data-format-preview] .cm-mergeView").waitForDisplayed({ timeout: 15000 });
    await browser.execute(() => [...document.querySelectorAll(".format-preview button")].find((b) => b.textContent === "Apply")?.click());
    await eventually(async () => (await editorText()) === "a{color:red;margin:0}b{padding:0}", { message: "CSS minified", detail: editorText });

    await browser.$(".tab[data-tab-id='h']").click();
    await palette("Minify Document");
    await browser.$("[data-format-preview] .cm-mergeView").waitForDisplayed({ timeout: 15000 });
    await press(Key.Enter);
    await eventually(async () => (await editorText()) === "<div> <span>a</span> <b>b</b> </div>", { message: "HTML minified", detail: editorText });

    await browser.$(".tab[data-tab-id='j']").click();
    await palette("Minify Document");
    await browser.$("[data-format-preview] .cm-mergeView").waitForDisplayed({ timeout: 15000 });
    await press(Key.Enter);
    await eventually(async () => (await editorText()) === '{"a":1,"list":[1,2]}', { message: "JSON minified", detail: editorText });
    // And back: Format Document reformats minified content.
    await browser.$(".cm-content").click();
    await press(Key.Shift, Key.Alt, "f");
    await eventually(async () => (await editorText()) === '{ "a": 1, "list": [1, 2] }\n', { timeout: 15000, message: "reformatted", detail: editorText });
  });

  test("formats on save using the project's Prettier config", async () => {
    await open([["x", "save/x.ts", "TypeScript"]], { "editor.formatOnSave": true });
    await browser.$(".cm-content").click();
    await press(Key.Ctrl, Key.End);
    await type('let y:string="s"');
    await press(Key.Ctrl, "s");
    await eventually(() => h.read("save/x.ts") === "let x: number = 1\nlet y: string = 's'\n", {
      timeout: 15000,
      message: "formatted on save",
      detail: () => h.read("save/x.ts"),
    });
    await eventually(() => browser.execute(() => !document.querySelector(".tab[data-tab-id='x'].is-dirty")), {
      message: "saved state",
      detail: async () => [await editorText(), h.read("save/x.ts"), await toasts()],
    });
  });

  test("formats a whole folder after confirmation, skipping broken files", async () => {
    await open([["m", "messy.js", "JavaScript"]], { "editor.tabSize": 2 });
    await palette("Format All Files in Folder");
    await browser.$(".dialog").waitForDisplayed();
    assert.match(await browser.$(".dialog").getText(), /Format \d+ files/);
    await browser.execute(() => [...document.querySelectorAll(".dialog__buttons button")].find((b) => b.textContent === "Format and Save")?.click());
    await eventually(async () => /Folder formatted/.test(await toasts()), { timeout: 30000, message: "done", detail: toasts });
    assert.equal(h.read("messy.js"), "const a = { b: 1, c: [1, 2] };\nfunction f(x) {\n  return x * 2;\n}\n");
    assert.equal(h.read("broken.js"), "const = ;\n");
    assert.equal(h.read("save/x.ts"), "let x: number = 1\nlet y: string = 's'\n");
    assert.match(await toasts(), /1 could not be formatted/);
    // Files opened only for formatting are closed again.
    const labels = await browser.execute(() => [...document.querySelectorAll(".tab .tab__label")].map((t) => t.textContent));
    assert.ok(!labels.includes("broken.js") && !labels.includes("x.ts"), `unexpected tabs: ${labels}`);
  });
});
