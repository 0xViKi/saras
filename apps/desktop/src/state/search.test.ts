import { describe, expect, it } from "vitest";
import { splitGlobs } from "./search";

describe("splitGlobs", () => {
  it("splits on top-level commas only", () => {
    expect(splitGlobs(" *.ts, src/**/*.{js,jsx} ,, dist ")).toEqual(["*.ts", "src/**/*.{js,jsx}", "dist"]);
    expect(splitGlobs("")).toEqual([]);
  });
});
