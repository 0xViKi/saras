import { describe, expect, it } from "vitest";
import { adjacentGroup, groupIds, leaf, parseLayout, removeGroup, setSplitSizes, splitGroup, type LayoutNode } from "./layoutTree";

describe("layout tree", () => {
  it("splits a single group into a row", () => {
    const t = splitGroup(leaf("a"), "a", "b", "right", "s1");
    expect(t).toEqual({ kind: "split", id: "s1", dir: "row", children: [leaf("a"), leaf("b")], sizes: [0.5, 0.5] });
    expect(groupIds(splitGroup(leaf("a"), "a", "b", "left", "s1"))).toEqual(["b", "a"]);
  });

  it("adds a sibling when splitting in the parent's direction", () => {
    let t = splitGroup(leaf("a"), "a", "b", "right", "s1");
    t = splitGroup(t, "b", "c", "right", "s2");
    expect(t.kind === "split" && t.children.length).toBe(3);
    expect(groupIds(t)).toEqual(["a", "b", "c"]);
    // b's half was divided between b and c.
    expect(t.kind === "split" && t.sizes).toEqual([0.5, 0.25, 0.25]);
  });

  it("nests a split in the other direction", () => {
    let t = splitGroup(leaf("a"), "a", "b", "right", "s1");
    t = splitGroup(t, "b", "c", "down", "s2");
    expect(t).toMatchObject({
      dir: "row",
      children: [leaf("a"), { kind: "split", dir: "column", children: [leaf("b"), leaf("c")] }],
    });
  });

  it("removes groups and collapses single-child splits", () => {
    let t = splitGroup(leaf("a"), "a", "b", "right", "s1");
    t = splitGroup(t, "b", "c", "down", "s2");
    const removed = removeGroup(t, "c")!;
    expect(removed).toEqual({ kind: "split", id: "s1", dir: "row", children: [leaf("a"), leaf("b")], sizes: [0.5, 0.5] });
    expect(removeGroup(leaf("a"), "a")).toBeNull();
    expect(removeGroup(removed, "a")).toEqual(leaf("b"));
  });

  it("normalises and clamps sizes", () => {
    const t = splitGroup(leaf("a"), "a", "b", "right", "s1");
    const resized = setSplitSizes(t, "s1", [0.99, 0.01]) as Extract<LayoutNode, { kind: "split" }>;
    expect(resized.sizes[1]).toBeGreaterThan(0.05);
    expect(resized.sizes.reduce((x, y) => x + y, 0)).toBeCloseTo(1);
  });

  it("parses stored layouts defensively", () => {
    const known = new Set(["a", "b"]);
    const raw = {
      kind: "split",
      id: "s1",
      dir: "row",
      children: [{ kind: "group", id: "a" }, { kind: "group", id: "zzz" }, { kind: "group", id: "b" }, { kind: "group", id: "a" }],
      sizes: [1, 1, "x", 2],
    };
    const t = parseLayout(raw, known)!;
    expect(groupIds(t)).toEqual(["a", "b"]);
    expect(parseLayout({ kind: "split", id: "s", dir: "diagonal", children: [] }, known)).toBeNull();
    expect(parseLayout(null, known)).toBeNull();
    expect(parseLayout({ kind: "group", id: "a" }, known)).toEqual(leaf("a"));
  });

  it("finds adjacent groups with wrap-around", () => {
    let t = splitGroup(leaf("a"), "a", "b", "right", "s1");
    t = splitGroup(t, "b", "c", "right", "s2");
    expect(adjacentGroup(t, "a", 1)).toBe("b");
    expect(adjacentGroup(t, "a", -1)).toBe("c");
    expect(adjacentGroup(leaf("a"), "a", 1)).toBeNull();
  });
});
