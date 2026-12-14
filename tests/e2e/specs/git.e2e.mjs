import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, before, describe, test } from "node:test";
import { Key } from "webdriverio";
import { eventually, Harness } from "../harness.mjs";

/** Phase 3: source control. */

const h = new Harness();
let browser;

const press = (...keys) => browser.keys(keys);
const type = async (text) => {
  for (const ch of text) await browser.keys(ch);
};

function git(...args) {
  return execFileSync("git", args, { cwd: h.ws, env: h.env, encoding: "utf8" }).trim();
}

const rowsOf = (group) =>
  browser.execute((g) => [...document.querySelectorAll(`[data-scm-group='${g}'] .scm__row`)].map((r) => r.dataset.path), group);

/** Click a hidden hover action of a change row. */
const rowAction = (group, path, label) =>
  browser.execute(
    (g, p, l) => {
      const row = [...document.querySelectorAll(`[data-scm-group='${g}'] .scm__row`)].find((r) => r.dataset.path === p);
      const btn = row?.querySelector(`button[aria-label='${l}']`);
      btn?.click();
      return !!btn;
    },
    group,
    path,
    label,
  );

before(async () => {
  // Isolate from the developer's own Git configuration.
  const cfg = join(h.dir, "gitconfig");
  writeFileSync(cfg, "[user]\n\tname = E2E\n\temail = e2e@example.com\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n");
  h.env.GIT_CONFIG_GLOBAL = cfg;
  h.env.GIT_CONFIG_NOSYSTEM = "1";
  h.writeWorkspace({ "a.txt": "one\ntwo\nthree\n", "b.txt": "bee\n" });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "Initial commit");
  await h.start();
});

afterEach(async () => {
  await h.quit({ settle: 300 });
});

after(async () => {
  await h.stop();
});

function seed(docs = []) {
  h.seedSettings({});
  h.seedSession({
    workspace: { root: h.ws, expanded: [h.ws] },
    docs: docs.map((d) => ({ untitledIndex: null, pinned: false, selection: null, scrollTop: 0, languageId: "Plain Text", ...d })),
    activeId: docs[0]?.id ?? null,
  });
}

describe("source control", () => {
  test("shows changes, diffs, stages, commits and branches", async () => {
    writeFileSync(h.path("a.txt"), "one\nTWO\nthree\n");
    writeFileSync(h.path("c.txt"), "new file\n");
    seed([{ id: "a", path: h.path("a.txt") }]);
    browser = await h.launch();
    await browser.$(".cm-content").waitForDisplayed();

    // Gutter marker against the staged version.
    await eventually(async () => await browser.$(".cm-change-marker--modified").isExisting(), { message: "change marker" });
    const markers = () =>
      browser.execute(() => [...document.querySelectorAll(".cm-change-marker")].filter((m) => m.parentElement.style.visibility !== "hidden").length);
    assert.equal(await markers(), 1);

    // Status bar branch and the Source Control view.
    await eventually(async () => (await browser.$("[data-git-branch]").getText()) === "main", { message: "branch in status bar" });
    await press(Key.Ctrl, Key.Shift, "g");
    await browser.$(".scm").waitForDisplayed();
    await eventually(async () => JSON.stringify(await rowsOf("changes")) === '["a.txt"]', { message: "changes", detail: () => rowsOf("changes") });
    assert.deepEqual(await rowsOf("untracked"), ["c.txt"]);
    assert.equal(await browser.$(".explorer").isExisting(), false);

    // Diff of the working-tree change.
    await browser.$("[data-scm-group='changes'] .scm__row[data-path='a.txt']").click();
    await browser.$(".diff-view .cm-mergeView").waitForDisplayed();
    const sides = await browser.execute(() =>
      [...document.querySelectorAll(".diff-view .cm-merge-a .cm-content, .diff-view .cm-merge-b .cm-content")].map((e) => e.textContent),
    );
    assert.ok(sides[0].includes("two") && sides[1].includes("TWO"), JSON.stringify(sides));
    assert.equal(await browser.execute(() => document.querySelector(".tab.is-active .tab__label")?.textContent), "a.txt (Working Tree)");

    // Stage one file, commit with the message box.
    assert.ok(await rowAction("changes", "a.txt", "Stage"));
    await eventually(async () => JSON.stringify(await rowsOf("staged")) === '["a.txt"]', { message: "staged" });
    await browser.$(".scm__message").click();
    await type("Change two");
    await press(Key.Ctrl, Key.Enter);
    await eventually(() => git("log", "-1", "--format=%s") === "Change two", { message: "committed", timeout: 10000 });
    await eventually(async () => (await rowsOf("staged")).length === 0, { message: "staged list cleared" });
    assert.deepEqual(await rowsOf("untracked"), ["c.txt"], "unstaged files stay out of the commit");
    assert.equal(git("status", "--porcelain"), "?? c.txt");
    assert.equal(await browser.$(".scm__message").getValue(), "");

    // Gutter markers clear once the change is committed.
    await browser.$(".tab[data-tab-id='a']").click();
    await browser.$(".cm-content").waitForDisplayed();
    await eventually(async () => (await markers()) === 0, { message: "markers cleared", detail: markers });

    // History lists the commit.
    await browser.$(".scm__history .scm__section-toggle").click();
    const subjects = () => browser.execute(() => [...document.querySelectorAll(".scm__subject")].map((e) => e.textContent).join("|"));
    await eventually(async () => (await subjects()) === "Change two|Initial commit", { message: "history", detail: subjects });

    // Create a branch from the branch picker.
    await browser.$(".scm__branch-name").click();
    await browser.$(".ui-picker__input").waitForDisplayed();
    await type("feature-x");
    const activeRow = () => browser.execute(() => document.querySelector(".ui-picker__row.is-active")?.textContent ?? "");
    await eventually(async () => (await activeRow()).includes("Create branch feature-x"), { message: "create row", detail: activeRow });
    await press(Key.Enter);
    await eventually(() => git("branch", "--show-current") === "feature-x", { message: "branch created" });
    await eventually(async () => (await browser.$("[data-git-branch]").getText()) === "feature-x", { message: "status bar follows" });

    // Switch back.
    await browser.$(".scm__branch-name").click();
    await browser.$(".ui-picker__input").waitForDisplayed();
    await type("main");
    await eventually(async () => (await activeRow()).startsWith("main"), { message: "main row", detail: activeRow });
    await press(Key.Enter);
    await eventually(() => git("branch", "--show-current") === "main", { message: "switched back" });

    // Discard an untracked file: it goes to the trash after confirming.
    assert.ok(await rowAction("untracked", "c.txt", "Discard changes"));
    const dialog = await browser.$(".dialog");
    await dialog.waitForDisplayed();
    assert.ok((await dialog.getText()).includes("moved to the trash"));
    await press(Key.Escape);
    assert.ok(existsSync(h.path("c.txt")), "cancel keeps the file");
  });

  test("does not run git in a repository whose config runs programs until trusted", async () => {
    const marker = join(h.dir, "fsmonitor-ran");
    const hook = join(h.dir, "fsmonitor.sh");
    writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`);
    chmodSync(hook, 0o755);
    git("config", "core.fsmonitor", hook);
    try {
      seed([]);
      browser = await h.launch();
      await press(Key.Ctrl, Key.Shift, "g");
      await browser.$(".scm__trust").waitForDisplayed();
      assert.ok((await browser.$(".scm__trust").getText()).includes("core.fsmonitor"));
      assert.equal(await browser.$("[data-git-branch]").isExisting(), false);
      assert.equal(existsSync(marker), false, "the fsmonitor hook did not run");

      await browser.$(".scm__trust button").click();
      await browser.$(".scm__branch").waitForDisplayed();
      assert.equal(await browser.$(".scm__trust").isExisting(), false);
    } finally {
      git("config", "--unset", "core.fsmonitor");
    }
  });
});
