import { describe, expect, it } from "vitest";
import { parseKeybindings } from "./keybindings";

describe("parseKeybindings", () => {
  it("accepts VS Code's array shape and the stored shape, dropping bad entries", () => {
    const list = [
      { key: "ctrl+alt+s", command: "file.saveAll" },
      { key: "ctrl+nope+", command: "x" },
      { key: 3, command: "y" },
      { key: "f5", command: "z", when: "editorFocus" },
    ];
    const a = parseKeybindings(list);
    expect(a.bindings).toEqual([
      { key: "ctrl+alt+s", command: "file.saveAll" },
      { key: "f5", command: "z", when: "editorFocus" },
    ]);
    expect(a.rejected).toHaveLength(2);
    expect(parseKeybindings({ version: 1, bindings: list }).bindings).toHaveLength(2);
    expect(parseKeybindings(null)).toEqual({ bindings: [], rejected: [] });
    expect(parseKeybindings({ nope: 1 }).rejected).toHaveLength(1);
  });
});
