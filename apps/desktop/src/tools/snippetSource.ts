/** User snippets as a completion source in every editor. */
import { EditorState, snippetCompletion, type Completion, type CompletionSource, type Extension } from "@saras/editor";
import { getDoc } from "../documents/store";
import { getSetting } from "../settings/store";
import { snippetsForLanguage, type UserSnippet } from "./snippets";

export function snippetOption(s: UserSnippet): Completion {
  return snippetCompletion(s.body, { label: s.prefix, detail: s.description || "snippet", type: "text", boost: 1, section: "Your snippets" });
}

export function userSnippetExtension(docId: string): Extension {
  const source: CompletionSource = (ctx) => {
    if (!getSetting("editor.snippetSuggestions")) return null;
    const word = ctx.matchBefore(/[\w$.-]*/);
    if (!word || (word.from === word.to && !ctx.explicit)) return null;
    const list = snippetsForLanguage(getDoc(docId)?.languageId ?? "");
    if (!list.length) return null;
    return { from: word.from, options: list.map(snippetOption), validFor: /^[\w$.-]*$/ };
  };
  return EditorState.languageData.of(() => [{ autocomplete: source }]);
}
