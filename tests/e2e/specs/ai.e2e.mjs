import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, test } from "node:test";
import { Key } from "webdriverio";
import { startAiServer } from "../fixtures/aiServer.mjs";
import { eventually, Harness, sleep } from "../harness.mjs";

/**
 * Phase 4: the AI assistant against a local test server (OpenAI-compatible
 * SSE and Ollama NDJSON), with keys in a real Secret Service keyring
 * (gnome-keyring on a private session bus).
 */

const KEY = "sk-test-0123456789abcdef";
const SOURCE = "const total = items.reduce((n) => n + 1, 0);\n";

/** Start a private D-Bus session with an unlocked gnome-keyring. */
function startKeyring() {
  const home = mkdtempSync(join(tmpdir(), "saras-keyring-"));
  const out = execFileSync("dbus-daemon", ["--session", "--fork", "--print-address=1", "--print-pid=1"], { encoding: "utf8" }).trim().split("\n");
  const [address, pid] = out;
  const env = { ...process.env, HOME: home, DBUS_SESSION_BUS_ADDRESS: address, XDG_DATA_HOME: join(home, "data") };
  const r = spawnSync("gnome-keyring-daemon", ["--unlock", "--components=secrets"], { env, input: "pw\n", encoding: "utf8" });
  if (r.status !== 0) throw new Error(`gnome-keyring-daemon failed: ${r.stderr}`);
  return { address, env, stop: () => process.kill(Number(pid)) };
}

const hasKeyring = spawnSync("sh", ["-c", "command -v dbus-daemon && command -v gnome-keyring-daemon && command -v secret-tool"]).status === 0;

let server;
let keyring;
let h;
let browser;

const press = (...keys) => browser.keys(keys);
const type = async (s) => {
  for (const ch of s) await browser.keys(ch);
};
const text = (sel) => browser.execute((s) => document.querySelector(s)?.textContent ?? null, sel);
const exists = (sel) => browser.execute((s) => !!document.querySelector(s), sel);
const visible = (sel) => browser.execute((s) => !!document.querySelector(s)?.getClientRects().length, sel);
const attr = (sel, a) => browser.execute((s, n) => document.querySelector(s)?.getAttribute(n) ?? null, sel, a);
const click = async (sel) => {
  const el = await browser.$(sel);
  await el.waitForDisplayed({ timeout: 8000 });
  try {
    await el.click();
  } catch (e) {
    const over = await browser.execute((q) => {
      const r = document.querySelector(q).getBoundingClientRect();
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return top ? top.outerHTML.slice(0, 300) : null;
    }, sel);
    await browser.saveScreenshot(join(tmpdir(), "saras-ai-intercept.png"));
    throw new Error(`${e.message}; covered by ${over}`);
  }
};
const setField = (sel, v) =>
  browser.execute(
    (s, val) => {
      const el = document.querySelector(s);
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(el, val);
      el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
      el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      return true;
    },
    sel,
    v,
  );
const focusEditor = () =>
  browser.execute(() => {
    const el = [...document.querySelectorAll(".cm-content")].find((e) => e.getClientRects().length);
    el.focus();
    return true;
  });
/** Text of the visible editor (CodeMirror lines, joined without newlines). */
const editorText = () => browser.execute(() => [...document.querySelectorAll(".cm-content")].find((e) => e.getClientRects().length)?.textContent ?? null);
const flat = (s) => s.replace(/\n/g, "");
const lastAssistant = '[data-ai-msg="assistant"]:last-of-type';
const assistantStatus = () => browser.execute(() => [...document.querySelectorAll('[data-ai-msg="assistant"]')].pop()?.getAttribute("data-ai-status") ?? null);
const assistantText = () => browser.execute(() => [...document.querySelectorAll('[data-ai-msg="assistant"]')].pop()?.textContent ?? null);
const chatRequests = () => server.requests.filter((r) => r.method === "POST");

const doc = (id, rel, languageId) => ({ id, path: h.path(rel), untitledIndex: null, pinned: false, selection: null, scrollTop: 0, languageId });

function seedProviders(providers, activeId) {
  const db = h.db();
  db.prepare("INSERT OR REPLACE INTO settings VALUES ('ai-config', ?, ?)").run(JSON.stringify({ providers, activeId }), Date.now());
  db.close();
}
const provider = (over) => ({
  id: "local",
  name: "Local test",
  kind: "openAiCompatible",
  endpoint: `http://127.0.0.1:${server.port}/v1`,
  model: "test-model",
  temperature: null,
  maxTokens: null,
  timeoutSecs: 30,
  stream: true,
  consentedOrigin: null,
  ...over,
});

async function sendMessage(msg) {
  await setField("[data-ai-input]", msg);
  await click("[data-ai-send]");
}

before(async () => {
  server = await startAiServer();
});
after(async () => {
  await server.close();
});

describe("AI assistant", { skip: !hasKeyring && "needs dbus-daemon, gnome-keyring-daemon and secret-tool" }, () => {
  before(async () => {
    keyring = startKeyring();
    h = new Harness();
    h.env.DBUS_SESSION_BUS_ADDRESS = keyring.address;
    h.writeWorkspace({ "a.js": SOURCE, "notes.md": "# Notes\n" });
    await h.start();
  });

  afterEach(async () => {
    await h.quit({ settle: 300 });
    server.requests.length = 0;
  });

  after(async () => {
    await h.stop();
    keyring.stop();
  });

  test("sets up a provider, keeps its key in the credential store and streams a reply", async () => {
    h.seedSettings({});
    h.seedSession({ workspace: { root: h.ws, expanded: [h.ws] }, docs: [doc("a", "a.js", "JavaScript")], activeId: "a" });
    browser = await h.launch();

    // Nothing is configured: the sidebar explains that and sends nothing.
    await click("[data-ai-toggle]");
    await browser.$("[data-ai-sidebar]").waitForDisplayed();
    assert.ok(await exists("[data-ai-setup]"), "welcome view without providers");

    await click("[data-ai-open-providers]");
    await setField("[data-ai-new-kind]", "openAiCompatible");
    await click("[data-ai-add-provider]");
    await browser.$("[data-ai-form]").waitForDisplayed();
    await setField("[data-ai-endpoint]", `http://127.0.0.1:${server.port}/v1`);
    await setField("[data-ai-key-input]", KEY);
    await click("[data-ai-key-save]");
    await eventually(async () => (await attr("[data-ai-key-status]", "data-ai-key-status")) === "keychain", { message: "key saved in keychain", detail: () => text("[data-ai-key]") });

    // The key is in the Secret Service, not in Saras's database or the page.
    const stored = spawnSync("secret-tool", ["search", "--all", "service", "dev.saras.Saras"], { env: keyring.env, encoding: "utf8" });
    assert.match(stored.stdout + stored.stderr, /ai:/, "an entry exists in the keyring");
    const db = h.db();
    const dump = JSON.stringify(db.prepare("SELECT * FROM settings").all());
    db.close();
    assert.ok(!dump.includes(KEY), "the key is not in the database");
    assert.equal(await browser.execute((k) => document.documentElement.outerHTML.includes(k) || JSON.stringify(localStorage).includes(k), KEY), false);

    // Models come from the server, through the key.
    await click("[data-ai-list-models]");
    await browser.$("[data-ai-models]").waitForDisplayed();
    await setField("[data-ai-models]", "test-model");
    const listing = server.requests.find((r) => r.url === "/v1/models");
    assert.equal(listing.headers.authorization, `Bearer ${KEY}`);

    // Chat: a local endpoint needs no consent prompt.
    await click("[data-ai-open-providers]"); // back to the chat
    await eventually(() => visible("[data-ai-input]"), { message: "composer" });
    assert.match(await text("[data-ai-destination]"), /this computer/);
    await sendMessage("Say hello");
    await eventually(async () => (await assistantStatus()) === "done", { message: "reply done", detail: assistantText });
    assert.match(await assistantText(), /Hello from the test model\./);
    const [req] = chatRequests();
    assert.equal(req.headers.authorization, `Bearer ${KEY}`);
    assert.equal(req.body.model, "test-model");
    assert.equal(req.body.stream, true);
    assert.ok(!JSON.stringify(req.body).includes("items.reduce"), "no document content without attaching it");
  });

  test("attaches the selection, previews the change, applies it without saving, and reverts", async () => {
    h.seedSettings({});
    seedProviders([provider()], "local");
    h.seedSession({ workspace: { root: h.ws, expanded: [h.ws] }, docs: [doc("a", "a.js", "JavaScript")], activeId: "a" });
    browser = await h.launch();
    await focusEditor();
    await press(Key.Ctrl, "a");
    await press(Key.Ctrl, "i"); // Add selection to the AI context (opens the sidebar).
    await eventually(() => exists('[data-ai-composer] [data-ai-chip="selection"]'), { message: "selection chip" });

    // The chip shows exactly what is sent.
    await click('[data-ai-composer] [data-ai-chip="selection"] .ai-chip__body');
    await browser.$("[data-ai-context-preview]").waitForDisplayed();
    assert.equal(await text("[data-ai-context-preview]"), SOURCE);
    await press(Key.Escape);

    await sendMessage("Refactor this to use length");
    await eventually(async () => (await assistantStatus()) === "done", { message: "reply done", detail: assistantText });
    const sent = JSON.stringify(chatRequests()[0].body.messages);
    assert.ok(sent.includes("items.reduce"), "the selection was sent");

    await click(`${lastAssistant} [data-ai-apply]`);
    await browser.$("[data-ai-review]").waitForDisplayed();
    assert.ok(Number(await attr("[data-ai-review-remaining]", "data-ai-review-remaining")) >= 1);
    await click("[data-ai-review-apply]");
    await eventually(async () => (await editorText()) === "const total = items.length;", { message: "change applied", detail: editorText });
    assert.equal(h.read("a.js"), SOURCE, "the file on disk is untouched until saved");

    await click(`${lastAssistant} [data-ai-revert]`);
    await eventually(async () => (await editorText()) === flat(SOURCE), { message: "reverted", detail: editorText });
    assert.ok(await exists(`${lastAssistant} [data-ai-apply]`), "can apply again");

    // Rejecting the review changes nothing.
    await click(`${lastAssistant} [data-ai-apply]`);
    await browser.$("[data-ai-review]").waitForDisplayed();
    await click("[data-ai-review-cancel]");
    await sleep(300);
    assert.equal(await editorText(), flat(SOURCE));
  });

  test("stops a streaming reply and shows provider errors", async () => {
    h.seedSettings({});
    seedProviders([provider(), provider({ id: "down", name: "Down", endpoint: "http://127.0.0.1:9/v1" })], "local");
    h.seedSession({ workspace: { root: h.ws, expanded: [h.ws] }, docs: [], activeId: null, layout: { aiVisible: true } });
    browser = await h.launch();
    await eventually(() => visible("[data-ai-input]"), { message: "composer" });

    await sendMessage("Be slow please");
    await eventually(async () => /word3 /.test((await assistantText()) ?? ""), { message: "streaming started", timeout: 10000 });
    assert.equal(await assistantStatus(), "streaming");
    await click("[data-ai-stop]");
    await eventually(async () => (await assistantStatus()) === "cancelled", { message: "cancelled" });
    const words = ((await assistantText()) ?? "").match(/word\d+/g).length;
    assert.ok(words < 200, `stopped early (${words} words)`);

    await setField("[data-ai-active-provider]", "down");
    await sendMessage("Hello?");
    await eventually(async () => (await assistantStatus()) === "error", { message: "error shown", timeout: 15000 });
    assert.equal(await attr(`${lastAssistant} [data-ai-error]`, "data-ai-error"), "network");
  });

  test("asks before sending to a provider on another computer", async () => {
    h.seedSettings({});
    seedProviders([provider({ id: "remote", name: "Remote", endpoint: `http://127.0.0.2:${server.port}/v1` })], "remote");
    h.seedSession({ workspace: { root: h.ws, expanded: [h.ws] }, docs: [], activeId: null });
    browser = await h.launch();
    await click("[data-ai-toggle]");
    await eventually(() => visible("[data-ai-input]"), { message: "composer" });

    await sendMessage("Say hello");
    await browser.$(".dialog").waitForDisplayed();
    assert.match(await browser.$(".dialog").getText(), /127\.0\.0\.2/);
    await click("//*[contains(@class,'dialog')]//button[normalize-space()='Cancel']");
    await sleep(500);
    assert.equal(chatRequests().length, 0, "nothing is sent after Cancel");

    await click("[data-ai-send]");
    await browser.$(".dialog").waitForDisplayed();
    await click("//*[contains(@class,'dialog')]//button[normalize-space()='Send']");
    await eventually(async () => (await assistantStatus()) === "done", { message: "reply done", detail: assistantText });
    assert.equal(chatRequests().length, 1);

    // Asked once per origin.
    await sendMessage("Say hello again");
    await eventually(() => chatRequests().length === 2, { message: "second request" });
    assert.equal(await exists(".dialog"), false);
  });

  test("talks to Ollama and refuses a key for a different endpoint", async () => {
    h.seedSettings({});
    seedProviders(
      [
        provider({ id: "ollama", name: "Ollama", kind: "ollama", endpoint: `http://127.0.0.1:${server.port}`, model: "local-model:1b" }),
        provider({ id: "keyed", name: "Keyed", endpoint: `http://localhost:${server.port}/v1` }),
      ],
      "ollama",
    );
    h.seedSession({ workspace: { root: h.ws, expanded: [h.ws] }, docs: [], activeId: null });
    browser = await h.launch();
    await click("[data-ai-toggle]");
    await eventually(() => visible("[data-ai-input]"), { message: "composer" });
    await sendMessage("Say hello");
    await eventually(async () => (await assistantStatus()) === "done", { message: "ollama reply", detail: assistantText });
    assert.match(await assistantText(), /Hello from the test model\./);
    assert.equal(chatRequests()[0].url, "/api/chat");

    // A key saved for localhost is not sent to 127.0.0.1.
    await click("[data-ai-open-providers]");
    await click('[data-ai-provider="keyed"]');
    await setField("[data-ai-key-input]", KEY);
    await click("[data-ai-key-save]");
    await eventually(async () => (await attr("[data-ai-key-status]", "data-ai-key-status")) === "keychain", { message: "key saved" });
    await setField("[data-ai-endpoint]", `http://127.0.0.1:${server.port}/v1`);
    await eventually(async () => /not sent to/.test((await text("[data-ai-form]")) ?? ""), { message: "origin warning" });
    await click("[data-ai-use]");
    await click("[data-ai-open-providers]");
    server.requests.length = 0;
    await sendMessage("Say hello");
    await eventually(async () => (await assistantStatus()) === "error", { message: "refused", detail: assistantText });
    assert.equal(await attr(`${lastAssistant} [data-ai-error]`, "data-ai-error"), "config");
    assert.equal(chatRequests().length, 0, "nothing sent with the wrong key");
  });

  test("AI can be turned off entirely", async () => {
    h.seedSettings({ "ai.enabled": false });
    h.seedSession({ workspace: { root: h.ws, expanded: [h.ws] }, docs: [], activeId: null });
    browser = await h.launch();
    await sleep(500);
    assert.equal(await exists("[data-ai-toggle]"), false);
    assert.equal(await exists("[data-ai-sidebar]"), false);
  });
});

describe("AI assistant without a credential store", () => {
  let h2;
  before(async () => {
    h2 = new Harness();
    h2.env.DBUS_SESSION_BUS_ADDRESS = "unix:path=/nonexistent/saras-test-bus";
    await h2.start();
  });
  after(async () => {
    await h2.stop();
  });

  test("offers a session-only key", async () => {
    h = h2;
    h2.seedSettings({});
    seedProviders([provider({ id: "oa", name: "OpenAI test", kind: "openAi", endpoint: `http://127.0.0.1:${server.port}/v1` })], "oa");
    h2.seedSession({ workspace: null, docs: [], activeId: null });
    browser = await h2.launch();
    await click("[data-ai-toggle]");
    await click("[data-ai-open-providers]");
    await browser.$("[data-ai-keychain-unavailable]").waitForDisplayed();
    await setField("[data-ai-key-input]", KEY);
    assert.equal(await browser.$("[data-ai-key-save]").isEnabled(), false);
    await click("[data-ai-key-session]");
    await eventually(async () => (await attr("[data-ai-key-status]", "data-ai-key-status")) === "session", { message: "session key" });
    await click("[data-ai-open-providers]");
    server.requests.length = 0;
    await sendMessage("Say hello");
    await eventually(async () => (await assistantStatus()) === "done", { message: "reply done", detail: assistantText });
    assert.equal(chatRequests()[0].headers.authorization, `Bearer ${KEY}`);
    await h2.quit({ settle: 300 });

    // Session keys are gone after a restart. (The sidebar is restored open.)
    browser = await h2.launch();
    await browser.$("[data-ai-sidebar]").waitForDisplayed();
    await click("[data-ai-open-providers]");
    await eventually(async () => (await attr("[data-ai-key-status]", "data-ai-key-status")) === "none", { message: "no key after restart" });
    await h2.quit({ settle: 300 });
  });
});
