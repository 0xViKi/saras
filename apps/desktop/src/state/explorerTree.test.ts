import { describe, expect, it } from "vitest";
import type { DirEntry } from "@saras/shared-types";
import { flattenTree } from "./explorerTree";

const f = (path: string, kind: DirEntry["kind"] = "file", hidden = false): DirEntry => ({
  name: path.split("/").pop()!,
  path,
  kind,
  hidden,
  size: 0,
});

const children = {
  "/w": [f("/w/src", "directory"), f("/w/.git", "directory", true), f("/w/README.md")],
  "/w/src": [f("/w/src/main.rs"), f("/w/src/lib.rs")],
};

describe("flattenTree", () => {
  it("shows only expanded folders' children", () => {
    const rows = flattenTree("/w", children, {}, {}, { showHidden: false, filter: "" });
    expect(rows.map((r) => r.entry.name)).toEqual(["src", "README.md"]);
    const open = flattenTree("/w", children, { "/w/src": true }, {}, { showHidden: false, filter: "" });
    expect(open.map((r) => `${r.depth}:${r.entry.name}`)).toEqual(["0:src", "1:main.rs", "1:lib.rs", "0:README.md"]);
  });

  it("can show hidden entries", () => {
    const rows = flattenTree("/w", children, {}, {}, { showHidden: true, filter: "" });
    expect(rows.map((r) => r.entry.name)).toContain(".git");
  });

  it("filters files and prunes empty folders", () => {
    const rows = flattenTree("/w", children, { "/w/src": true }, {}, { showHidden: false, filter: "main" });
    expect(rows.map((r) => r.entry.name)).toEqual(["src", "main.rs"]);
  });
});
