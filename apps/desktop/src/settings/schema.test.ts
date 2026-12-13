import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, diffFromDefaults, SETTINGS, validateSettings } from "./schema";

describe("settings schema", () => {
  it("has unique keys and valid defaults", () => {
    const keys = SETTINGS.map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(validateSettings(DEFAULT_SETTINGS).rejected).toEqual([]);
  });

  it("keeps valid values, clamps numbers and rejects bad ones", () => {
    const { settings, rejected } = validateSettings({
      "editor.tabSize": 99,
      "editor.wordWrap": "yes",
      "editor.lineNumbers": "relative",
      "keyboard.profile": "nano",
      "unknown.key": 1,
    });
    expect(settings["editor.tabSize"]).toBe(16);
    expect(settings["editor.wordWrap"]).toBe(false);
    expect(settings["editor.lineNumbers"]).toBe("relative");
    expect(settings["keyboard.profile"]).toBe("vscode");
    expect(rejected.sort()).toEqual(["editor.wordWrap", "keyboard.profile"]);
  });

  it("ignores non-object input", () => {
    expect(validateSettings(null).settings).toEqual(DEFAULT_SETTINGS);
    expect(validateSettings([1]).settings).toEqual(DEFAULT_SETTINGS);
  });

  it("persists only changed values", () => {
    expect(diffFromDefaults({ ...DEFAULT_SETTINGS, "editor.fontSize": 16 })).toEqual({ "editor.fontSize": 16 });
  });
});
