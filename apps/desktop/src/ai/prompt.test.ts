import { describe, expect, it } from "vitest";
import type { ContextItem } from "./context";
import { BASE_INSTRUCTIONS, buildMessages, codeBlocks, estimateTokens, renderContext, segments } from "./prompt";

const sel: ContextItem = { id: "1", kind: "selection", label: "a.ts:3", text: "const x = 1;", languageId: "TypeScript", path: "src/a.ts" };

describe("AI prompt", () => {
  it("writes context in tagged, fenced blocks", () => {
    const out = renderContext([sel, { id: "2", kind: "terminal", label: "t", text: "$ ls\nfile" }]);
    expect(out).toBe("<context>\n## Selected text (src/a.ts, TypeScript)\n```typescript\nconst x = 1;\n```\n\n## Terminal output\n```\n$ ls\nfile\n```\n</context>");
    expect(renderContext([])).toBe("");
  });

  it("uses a longer fence when the text contains one", () => {
    const out = renderContext([{ id: "3", kind: "document", label: "r.md", text: "```js\nx\n```", path: "r.md" }]);
    expect(out).toContain("````\n```js\nx\n```\n````");
  });

  it("builds the message list with instructions and history", () => {
    const msgs = buildMessages(
      [
        { role: "user", text: "Explain", context: [sel] },
        { role: "assistant", text: "It declares x.", context: [] },
        { role: "user", text: "Shorter?", context: [] },
      ],
      "Answer in French.",
    );
    expect(msgs.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(msgs[0]!.content.startsWith(BASE_INSTRUCTIONS)).toBe(true);
    expect(msgs[0]!.content).toContain("Answer in French.");
    expect(msgs[1]!.content.startsWith("<context>")).toBe(true);
    expect(msgs[1]!.content.endsWith("\n\nExplain")).toBe(true);
    expect(msgs[3]!.content).toBe("Shorter?");
    expect(estimateTokens(msgs)).toBeGreaterThan(10);
  });

  it("finds code blocks and splits answers while streaming", () => {
    const text = "Here:\n```ts\nlet a = 1;\n```\nand\n~~~mermaid\ngraph TD\nA-->B\n~~~\n";
    expect(codeBlocks(text)).toEqual([
      { lang: "ts", code: "let a = 1;" },
      { lang: "mermaid", code: "graph TD\nA-->B" },
    ]);
    const parts = segments(text);
    expect(parts.map((p) => p.kind)).toEqual(["prose", "code", "prose", "code", "prose"]);
    const open = segments("Start\n```py\nprint(1)\nprint(");
    expect(open[1]).toMatchObject({ kind: "code", open: true, block: { lang: "py", code: "print(1)\nprint(" } });
    const closed = segments("```\nx\n```");
    expect(closed[0]).toMatchObject({ kind: "code", open: false });
  });
});
