import { describe, expect, it } from "vitest";
import { BUILTIN_THEMES, contrastRatio, parseTheme, themeToCssVars, ThemeValidationError } from "./index";

describe("built-in themes", () => {
  it("have unique ids", () => {
    const ids = BUILTIN_THEMES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  for (const theme of BUILTIN_THEMES) {
    it(`${theme.name} meets contrast minimums`, () => {
      const bg = theme.editor.background;
      expect(contrastRatio(theme.editor.foreground, bg)).toBeGreaterThanOrEqual(7);
      expect(contrastRatio(theme.ui.text, theme.ui.panel)).toBeGreaterThanOrEqual(7);
      expect(contrastRatio(theme.ui.textMuted, theme.ui.panel)).toBeGreaterThanOrEqual(4.5);
      for (const [role, color] of Object.entries(theme.syntax)) {
        expect(contrastRatio(color, bg), `${theme.id} syntax.${role}`).toBeGreaterThanOrEqual(3.5);
      }
    });
  }

  it("flatten to css variables", () => {
    const vars = themeToCssVars(BUILTIN_THEMES[0]!);
    expect(vars["--ui-text-muted"]).toBe(BUILTIN_THEMES[0]!.ui.textMuted);
    expect(vars["--syntax-keyword"]).toBeDefined();
  });
});

describe("parseTheme", () => {
  it("accepts a partial theme and fills the rest", () => {
    const t = parseTheme({ id: "mine", name: "Mine", kind: "light", ui: { accent: "#ff0000" } });
    expect(t.ui.accent).toBe("#ff0000");
    expect(t.ui.text).toBe(BUILTIN_THEMES.find((x) => x.kind === "light")!.ui.text);
  });

  it("rejects values that are not colours", () => {
    expect(() =>
      parseTheme({ id: "x", name: "X", ui: { accent: "red; background: url(http://evil)" } }),
    ).toThrow(ThemeValidationError);
    expect(() => parseTheme({ id: "Bad Id", name: "X" })).toThrow(ThemeValidationError);
    expect(() => parseTheme("nope")).toThrow(ThemeValidationError);
  });

  it("drops unknown keys", () => {
    const t = parseTheme({ id: "x", name: "X", ui: { bogus: "#fff" } });
    expect("bogus" in t.ui).toBe(false);
  });
});
