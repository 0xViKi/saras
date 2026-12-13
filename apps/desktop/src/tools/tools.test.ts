import { describe, expect, it } from "vitest";
import { contrast, nameOf, parseColor, toHex, toHsl, toRgb } from "./color";
import { formats, parseTime } from "./timestamp";
import { inspectUuid, uuidV4, uuidV7 } from "./uuid";

describe("colour", () => {
  it("parses CSS colour syntaxes", () => {
    expect(parseColor("#f00")).toEqual({ r: 255, g: 0, b: 0, a: 1 });
    expect(parseColor("rebeccapurple")).toEqual({ r: 102, g: 51, b: 153, a: 1 });
    expect(toHex(parseColor("rgb(255 128 0 / 50%)")!)).toBe("#ff800080");
    expect(toRgb(parseColor("rgba(10, 20, 30, 0.25)")!)).toBe("rgba(10, 20, 30, 0.25)");
    expect(toHex(parseColor("hsl(120, 100%, 50%)")!)).toBe("#00ff00");
    expect(toHex(parseColor("hsl(0.5turn 100% 25%)")!)).toBe("#008080");
    expect(parseColor("nope")).toBeNull();
    expect(parseColor("rgb(1,2)")).toBeNull();
  });

  it("converts and names colours", () => {
    const c = parseColor("#663399")!;
    expect(toHsl(c)).toBe("hsl(270, 50%, 40%)");
    expect(nameOf(c)).toBe("rebeccapurple");
    expect(Math.round(contrast(parseColor("#000")!, parseColor("#fff")!))).toBe(21);
    expect(contrast(parseColor("#777")!, parseColor("#fff")!)).toBeCloseTo(4.48, 2);
  });
});

describe("timestamps", () => {
  it("guesses the unit from the size", () => {
    expect(parseTime("1700000000")!.ms).toBe(1700000000000);
    expect(parseTime("1700000000123")!.ms).toBe(1700000000123);
    expect(parseTime("1700000000123456")!.ms).toBeCloseTo(1700000000123.456, 3);
    expect(parseTime("1700000000123456789")!.source).toMatch(/nanoseconds/);
    expect(parseTime("10", "ms")!.ms).toBe(10);
  });

  it("parses dates and formats them", () => {
    expect(parseTime("2024-02-29T12:00:00Z")!.ms).toBe(Date.UTC(2024, 1, 29, 12));
    expect(parseTime("Thu, 01 Jan 1970 00:00:01 GMT")!.ms).toBe(1000);
    expect(parseTime("2024-01-01T10:00")!.source).toMatch(/local/);
    expect(parseTime("yesterday-ish")).toBeNull();
    const f = Object.fromEntries(formats(0).map((x) => [x.label, x.value]));
    expect(f["ISO 8601 (UTC)"]).toBe("1970-01-01T00:00:00.000Z");
    expect(f["Unix seconds"]).toBe("0");
  });
});

describe("uuid", () => {
  it("makes valid v4 and time-ordered v7 ids", () => {
    const a = uuidV4();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(new Set(Array.from({ length: 100 }, uuidV4)).size).toBe(100);
    const t = Date.UTC(2025, 0, 2, 3, 4, 5, 6);
    const b = uuidV7(t);
    expect(b).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]/);
    expect(inspectUuid(b)).toMatchObject({ version: 7, variant: "RFC 9562" });
    expect(inspectUuid(b)!.time!.getTime()).toBe(t);
    expect(uuidV7(t) < uuidV7(t + 1)).toBe(true);
    expect(inspectUuid("{C232AB00-9414-11EC-B3C8-9F6BDECED846}")!.time!.toISOString()).toBe("2022-02-22T19:22:22.000Z");
    expect(inspectUuid("not-a-uuid")).toBeNull();
  });
});

import { runRegex } from "./regex";
import { flatten, formatPath, pathKey, pathsToDepth } from "./jsonTree";

describe("regex", () => {
  it("lists matches with groups and previews replacement", () => {
    const r = runRegex({ id: 1, pattern: "(?<k>\\w+)=(\\d+)", flags: "", text: "a=1, b=22, c=x", replace: "$2:$<k>" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.matches.map((m) => m.text)).toEqual(["a=1", "b=22"]);
    expect(r.matches[1]).toMatchObject({ index: 5, end: 9, groups: ["b", "22"], named: { k: "b" } });
    expect(r.replaced).toBe("1:a, b=22, c=x");
    const g = runRegex({ id: 2, pattern: "\\d", flags: "g", text: "1 2 3", replace: "#" });
    expect(g.ok && g.replaced).toBe("# # #");
  });

  it("reports invalid patterns and handles empty matches", () => {
    expect(runRegex({ id: 1, pattern: "(", flags: "", text: "x", replace: null }).ok).toBe(false);
    const r = runRegex({ id: 1, pattern: "x*", flags: "", text: "ab", replace: null });
    expect(r.ok && r.matches.length).toBe(3);
  });
});

describe("JSON tree", () => {
  const data = { a: 1, list: [true, null, { "odd key": "v" }], empty: {} };
  it("flattens expanded containers", () => {
    let { rows } = flatten(data, new Set());
    expect(rows.map((r) => r.key)).toEqual([null, "a", "list", "empty"]);
    expect(rows[2]).toMatchObject({ type: "array", preview: "[3]", expandable: true, expanded: false });
    expect(rows[3]).toMatchObject({ expandable: false });
    ({ rows } = flatten(data, new Set([pathKey(["list"]), pathKey(["list", 2])])));
    expect(rows.map((r) => r.preview)).toEqual(["{3}", "1", "[3]", "true", "null", "{1}", '"v"', "{0}"]);
    expect(formatPath(rows[6]!.path)).toBe('$.list[2]["odd key"]');
    expect(pathsToDepth(data, 2).size).toBe(3);
    expect(flatten(data, pathsToDepth(data, 9), 3).truncated).toBe(true);
  });
});

import { renderMarkdown } from "./markdown";
import { fromVsCodeBody, validate } from "./snippets";

describe("markdown preview", () => {
  it("renders GitHub-flavoured Markdown safely", () => {
    const html = renderMarkdown("# Title\n\n- [x] done\n- [ ] todo\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n![logo](x.png) [site](https://e.x) <script>alert(1)</script> <img src=x onerror=alert(1)>\n\n```js\nlet a = 1;\n```\n");
    expect(html).toContain("<h1>Title</h1>");
    expect(html).toContain("☑");
    expect(html).toContain("<table>");
    expect(html).toContain("[image: logo]");
    expect(html).toContain("site");
    expect(html).not.toMatch(/<script|<img|<a |href=/);
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("<pre><code");
  });
});

describe("snippets", () => {
  it("converts VS Code bodies and validates entries", () => {
    expect(fromVsCodeBody(["for ($1 of $2) {", "\t$0", "}"])).toBe("for (${1} of ${2}) {\n\t${}\n}");
    expect(fromVsCodeBody("${1:name} ${2|a,b|} ${0}")).toBe("${1:name} ${2:a} ${}");
    expect(validate({ prefix: "", body: "x" })).toBeNull();
    expect(validate({ prefix: "log", body: "console.log(${})" })).toMatchObject({ language: "*", prefix: "log" });
  });
});
