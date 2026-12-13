import { describe, expect, it } from "vitest";
import { evaluateWhen, formatBinding, KeybindingResolver, normalizeBinding, profileBindings, strokeFromEvent, VSCODE_BINDINGS } from "./index";

const ev = (key: string, mods: Partial<{ ctrl: boolean; alt: boolean; shift: boolean; meta: boolean }> = {}, code?: string) => ({
  key,
  code,
  ctrlKey: !!mods.ctrl,
  altKey: !!mods.alt,
  shiftKey: !!mods.shift,
  metaKey: !!mods.meta,
});

describe("key notation", () => {
  it("normalises bindings", () => {
    expect(normalizeBinding("Shift+Ctrl+P", "linux")).toBe("ctrl+shift+p");
    expect(normalizeBinding("mod+k  mod+o", "windows")).toBe("ctrl+k ctrl+o");
    expect(normalizeBinding("mod+s", "macos")).toBe("meta+s");
    expect(normalizeBinding("ctrl++", "linux")).toBe("ctrl+=");
    expect(() => normalizeBinding("ctrl+shift", "linux")).toThrow();
  });

  it("reads physical keys so shift and layouts do not matter", () => {
    expect(strokeFromEvent(ev("P", { ctrl: true, shift: true }, "KeyP"))).toBe("ctrl+shift+p");
    expect(strokeFromEvent(ev("з", { ctrl: true }, "KeyP"))).toBe("ctrl+p");
    expect(strokeFromEvent(ev("Control", { ctrl: true }))).toBeNull();
    expect(strokeFromEvent(ev(" ", { ctrl: true }, "Space"))).toBe("ctrl+space");
  });

  it("formats for display", () => {
    expect(formatBinding("ctrl+shift+p", "linux")).toBe("Ctrl+Shift+P");
    expect(formatBinding("ctrl+k ctrl+o", "windows")).toBe("Ctrl+K Ctrl+O");
    expect(formatBinding("meta+shift+p", "macos")).toBe("⌘⇧P");
  });
});

describe("punctuation keys", () => {
  it("uses the physical key when Shift changes the character", () => {
    // Ctrl+Shift+[ types "{" on a US layout.
    expect(strokeFromEvent({ key: "{", code: "BracketLeft", ctrlKey: true, altKey: false, shiftKey: true, metaKey: false })).toBe(
      "ctrl+shift+[",
    );
    const r = new KeybindingResolver(VSCODE_BINDINGS, "linux");
    expect(r.handle({ key: "{", code: "BracketLeft", ctrlKey: true, altKey: false, shiftKey: true, metaKey: false }, { editorFocus: true })).toMatchObject({
      command: "editor.fold",
    });
  });

  it("keeps the typed character without modifiers", () => {
    expect(strokeFromEvent({ key: "{", code: "BracketLeft", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false })).toBe("{");
  });
});

describe("KeybindingResolver", () => {
  it("matches single strokes", () => {
    const r = new KeybindingResolver(VSCODE_BINDINGS, "linux");
    expect(r.handle(ev("p", { ctrl: true, shift: true }, "KeyP"))).toEqual({
      kind: "match",
      command: "workbench.commandPalette",
      args: undefined,
    });
    expect(r.handle(ev("q", { ctrl: true }, "KeyQ")).kind).toBe("none");
  });

  it("handles chords, including timeout", () => {
    const r = new KeybindingResolver(VSCODE_BINDINGS, "linux", 1000);
    expect(r.handle(ev("k", { ctrl: true }, "KeyK"), {}, 0).kind).toBe("pending");
    const m = r.handle(ev("o", { ctrl: true }, "KeyO"), {}, 10);
    expect(m).toMatchObject({ kind: "match", command: "file.openFolder" });

    r.handle(ev("k", { ctrl: true }, "KeyK"), {}, 0);
    // Chord expired: ctrl+o on its own is "open file".
    expect(r.handle(ev("o", { ctrl: true }, "KeyO"), {}, 5000)).toMatchObject({ command: "file.open" });
  });

  it("prefers a longer chord over a shorter binding with the same prefix", () => {
    const r = new KeybindingResolver(VSCODE_BINDINGS, "linux");
    // mod+k on its own is unbound but is a chord prefix.
    expect(r.handle(ev("k", { ctrl: true }, "KeyK")).kind).toBe("pending");
    expect(r.handle(ev("s", {}, "KeyS"))).toMatchObject({ command: "file.saveAll" });
  });

  it("respects when clauses", () => {
    const r = new KeybindingResolver(VSCODE_BINDINGS, "linux");
    expect(r.handle(ev("F2", {}, "F2")).kind).toBe("none");
    expect(r.handle(ev("F2", {}, "F2"), { explorerFocus: true })).toMatchObject({ command: "explorer.rename" });
  });

  it("lets later bindings override and remove earlier ones", () => {
    const r = new KeybindingResolver(
      [
        ...VSCODE_BINDINGS,
        { key: "ctrl+p", command: "custom.thing" },
        { key: "ctrl+b", command: "-workbench.toggleSidebar" },
      ],
      "linux",
    );
    expect(r.handle(ev("p", { ctrl: true }, "KeyP"))).toMatchObject({ command: "custom.thing" });
    expect(r.handle(ev("b", { ctrl: true }, "KeyB")).kind).toBe("none");
    expect(r.keysFor("workbench.quickOpen")).toEqual(["ctrl+e", "ctrl+p"]);
    expect(r.conflicts().map((c) => c.key)).toContain("ctrl+p");
  });

  it("evaluates && and || in when clauses", () => {
    const ctx = { a: true, b: false, c: true };
    expect(evaluateWhen("a && b || c", ctx)).toBe(true);
    expect(evaluateWhen("a && b || !c", ctx)).toBe(false);
    expect(evaluateWhen("!b && a", ctx)).toBe(true);
  });
});

describe("keyboard profiles", () => {
  it("gives Vim its ctrl keys only inside the editor text", () => {
    const r = new KeybindingResolver(profileBindings("vim", "linux"), "linux");
    const ctrlF = { key: "f", code: "KeyF", ctrlKey: true, shiftKey: false, altKey: false, metaKey: false };
    expect(r.handle(ctrlF, { editorFocus: true })).toEqual({ kind: "none" });
    expect(r.handle(ctrlF, { editorFocus: false })).toMatchObject({ kind: "match", command: "editor.find" });
    const off = new KeybindingResolver(profileBindings("vim", "linux", { vimCtrlKeys: false }), "linux");
    expect(off.handle(ctrlF, { editorFocus: true })).toMatchObject({ kind: "match", command: "editor.find" });
  });

  it("resolves Emacs keys in the editor and C-x chords everywhere", () => {
    const r = new KeybindingResolver(profileBindings("emacs", "linux"), "linux");
    const k = (key: string, mods: Partial<Record<"ctrlKey" | "altKey" | "shiftKey", boolean>> = {}) => ({
      key,
      code: /^\d$/.test(key) ? `Digit${key}` : `Key${key.toUpperCase()}`,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false,
      ...mods,
    });
    expect(r.handle(k("k", { ctrlKey: true }), { editorFocus: true })).toMatchObject({ command: "emacs.killLine" });
    expect(r.handle(k("p", { ctrlKey: true }), { editorFocus: false })).toMatchObject({ command: "workbench.quickOpen" });
    expect(r.handle(k("x", { ctrlKey: true }), {})).toMatchObject({ kind: "pending" });
    expect(r.handle(k("s", { ctrlKey: true }), {})).toMatchObject({ command: "file.save" });
    expect(r.handle(k("x", { ctrlKey: true }), {})).toMatchObject({ kind: "pending" });
    expect(r.handle(k("3"), {})).toMatchObject({ command: "editor.splitRight" });
  });
});
