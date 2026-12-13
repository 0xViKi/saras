import { describe, expect, it } from "vitest";
import { effectiveBindings } from "./KeybindingsPanel";

describe("effectiveBindings", () => {
  it("applies user additions and removals over defaults", () => {
    const defaults = [
      { key: "ctrl+s", command: "file.save" },
      { key: "ctrl+d", command: "editor.addNextOccurrence", when: "editorFocus" },
    ];
    const user = [
      { key: "ctrl+d", command: "-editor.addNextOccurrence" },
      { key: "ctrl+shift+d", command: "editor.addNextOccurrence", when: "editorFocus" },
      { key: "ctrl+k ctrl+s", command: "file.saveAll" },
    ];
    const eff = effectiveBindings(defaults, user);
    expect(eff.map((e) => [e.key, e.command, e.source])).toEqual([
      ["ctrl+s", "file.save", "default"],
      ["ctrl+shift+d", "editor.addNextOccurrence", "user"],
      ["ctrl+k ctrl+s", "file.saveAll", "user"],
    ]);
  });
});
