import { describe, expect, it } from "vitest";
import { fuzzyFilter, fuzzyMatch } from "./fuzzy";

describe("fuzzy", () => {
  it("matches subsequences only", () => {
    expect(fuzzyMatch("mn", "main.rs")).not.toBeNull();
    expect(fuzzyMatch("xyz", "main.rs")).toBeNull();
    expect(fuzzyMatch("", "anything")).toEqual({ score: 0, indices: [] });
  });

  it("ranks word starts and file names higher", () => {
    const files = ["src/components/Explorer.tsx", "src/state/explorerStore.ts", "docs/example.md"];
    const ranked = fuzzyFilter(files, "exp", (f) => f).map((r) => r.item);
    expect(ranked.at(-1)).toBe("docs/example.md");
    const r2 = fuzzyFilter(["a/b/settings.ts", "src/setup/tests.ts"], "set", (f) => f).map((r) => r.item);
    expect(r2[0]).toBe("a/b/settings.ts");
  });

  it("returns highlight indices", () => {
    expect(fuzzyMatch("ab", "xaxb")!.indices).toEqual([1, 3]);
  });
});
