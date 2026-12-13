import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../ipc/client", () => ({
  ipc: {
    putSettings: vi.fn(() => Promise.resolve()),
    getSettings: vi.fn((scope: string) =>
      Promise.resolve(scope === "workspace:/ws" ? { "editor.tabSize": 2, "keyboard.profile": "vim", "editor.wordWrap": 7 } : null),
    ),
  },
}));

const store = await import("./store");

describe("workspace settings", () => {
  beforeEach(async () => {
    store.initSettings({ "editor.tabSize": 8 });
    await store.loadWorkspaceSettings(null);
  });

  it("overrides user values while the folder is open, ignoring application-wide keys", async () => {
    const rejected = await store.loadWorkspaceSettings("/ws");
    expect(store.getSetting("editor.tabSize")).toBe(2);
    expect(store.getSetting("keyboard.profile")).toBe("vscode");
    expect(rejected.sort()).toEqual(["editor.wordWrap", "keyboard.profile"]);
    await store.loadWorkspaceSettings(null);
    expect(store.getSetting("editor.tabSize")).toBe(8);
  });

  it("writes to the chosen scope and resets an override back to the user value", async () => {
    await store.loadWorkspaceSettings("/ws");
    expect(store.setSetting("editor.tabSize", 3, "workspace")).toBe(true);
    expect(store.getSetting("editor.tabSize")).toBe(3);
    expect(store.setSetting("keyboard.profile", "emacs", "workspace")).toBe(false);
    store.setSetting("editor.tabSize", 6);
    expect(store.getSetting("editor.tabSize")).toBe(3);
    store.resetSetting("editor.tabSize", "workspace");
    expect(store.getSetting("editor.tabSize")).toBe(6);
  });

  it("refuses workspace changes with no folder open", () => {
    expect(store.setSetting("editor.tabSize", 3, "workspace")).toBe(false);
  });
});
