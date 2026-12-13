import { EditorView } from "@codemirror/view";
import { indentUnit } from "@codemirror/language";
import { describe, expect, it } from "vitest";
import {
  createEditorState,
  DEFAULT_EDITOR_OPTIONS,
  detectLanguage,
  languageById,
  languageNames,
  loadLanguage,
  reconfigure,
} from "./index";

describe("language detection", () => {
  it.each([
    ["main.rs", "Rust"],
    ["app.tsx", "TSX"],
    ["index.ts", "TypeScript"],
    ["script.py", "Python"],
    ["main.go", "Go"],
    ["Main.java", "Java"],
    ["prog.cpp", "C++"],
    ["style.css", "CSS"],
    ["page.html", "HTML"],
    ["data.json", "JSON"],
    ["README.md", "Markdown"],
    ["config.yaml", "YAML"],
    ["Cargo.toml", "TOML"],
    ["build.sh", "Shell"],
    ["query.sql", "SQL"],
    ["profile.ps1", "PowerShell"],
    ["Dockerfile", "Dockerfile"],
  ])("%s → %s", (file, lang) => {
    expect(detectLanguage(file)?.name).toBe(lang);
  });

  it("falls back to plain text", () => {
    expect(detectLanguage("notes.unknownext")).toBeNull();
    expect(languageById("Plain Text")).toBeNull();
    expect(languageNames()[0]).toBe("Plain Text");
  });

  it("loads grammars lazily", async () => {
    const support = await loadLanguage(detectLanguage("x.json"));
    expect(support).not.toBeNull();
  });
});

describe("editor state", () => {
  it("applies and reconfigures options", () => {
    const state = createEditorState({ doc: "a\nb", options: DEFAULT_EDITOR_OPTIONS });
    expect(state.facet(indentUnit)).toBe("    ");
    const view = new EditorView({ state, parent: document.body });
    view.dispatch({ effects: reconfigure({ ...DEFAULT_EDITOR_OPTIONS, insertSpaces: false, readOnly: true }) });
    expect(view.state.facet(indentUnit)).toBe("\t");
    expect(view.state.readOnly).toBe(true);
    view.destroy();
  });
});
