import { describe, expect, it } from "vitest";
import { basename, dirname, extname, isWithin, join, rebase, relative } from "./paths";

describe("paths", () => {
  it("handles POSIX paths", () => {
    expect(basename("/a/b/c.txt")).toBe("c.txt");
    expect(dirname("/a/b/c.txt")).toBe("/a/b");
    expect(dirname("/c.txt")).toBe("/");
    expect(join("/a/b", "c")).toBe("/a/b/c");
    expect(extname("/a/b.TAR.GZ")).toBe("gz");
    expect(extname("/a/.bashrc")).toBe("");
  });

  it("handles Windows paths", () => {
    expect(basename("C:\\Users\\me\\file.rs")).toBe("file.rs");
    expect(dirname("C:\\Users\\me\\file.rs")).toBe("C:\\Users\\me");
    expect(dirname("C:\\file.rs")).toBe("C:\\");
    expect(join("C:\\Users", "x")).toBe("C:\\Users\\x");
    expect(relative("C:\\Work", "c:\\work\\src\\main.rs")).toBe("src/main.rs");
  });

  it("computes containment without prefix confusion", () => {
    expect(isWithin("/ws", "/ws/a")).toBe(true);
    expect(isWithin("/ws", "/ws")).toBe(true);
    expect(isWithin("/ws", "/ws2/a")).toBe(false);
    expect(relative("/ws", "/other")).toBeNull();
  });

  it("rebases after renames", () => {
    expect(rebase("/ws/old/a/b.txt", "/ws/old", "/ws/new")).toBe("/ws/new/a/b.txt");
    expect(rebase("/ws/old", "/ws/old", "/ws/new")).toBe("/ws/new");
    expect(rebase("/ws/other", "/ws/old", "/ws/new")).toBeNull();
    expect(rebase("C:\\ws\\old\\a.txt", "C:\\ws\\old", "C:\\ws\\new")).toBe("C:\\ws\\new\\a.txt");
  });
});
