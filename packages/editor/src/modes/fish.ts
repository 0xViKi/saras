import type { StreamParser, StringStream } from "@codemirror/language";

/** fish shell scripts (.fish). Highlighting only. */

const KEYWORDS = new Set([
  "function", "end", "if", "else", "switch", "case", "for", "in", "while", "begin", "and", "or",
  "not", "return", "break", "continue", "set", "set_color", "status", "source", "exit", "builtin",
  "command", "emit", "argparse", "contains", "test", "string", "math", "read", "echo", "printf",
  "abbr", "alias", "complete", "functions", "bind", "cd", "type",
]);

interface State {
  /** Inside a string when non-null: the quote character. */
  quote: string | null;
}

function tokenString(stream: StringStream, state: State): string {
  const quote = state.quote!;
  while (!stream.eol()) {
    const ch = stream.next();
    if (ch === "\\") {
      stream.next();
      continue;
    }
    if (ch === quote) {
      state.quote = null;
      return "string";
    }
    if (quote === '"' && stream.peek() === "$") {
      // Leave the variable for the next token.
      return "string";
    }
  }
  return "string";
}

export const fish: StreamParser<State> = {
  name: "fish",
  startState: () => ({ quote: null }),
  token(stream, state) {
    if (state.quote) {
      if (state.quote === '"' && stream.match(/^\$[A-Za-z_][\w]*/)) return "variableName.special";
      return tokenString(stream, state);
    }
    if (stream.eatSpace()) return null;
    const ch = stream.peek();
    if (ch === "#") {
      stream.skipToEnd();
      return "comment";
    }
    if (ch === '"' || ch === "'") {
      stream.next();
      state.quote = ch;
      return tokenString(stream, state);
    }
    if (stream.match(/^\$[A-Za-z_][\w]*/) || stream.match(/^\$\$?/)) return "variableName.special";
    if (stream.match(/^--?[A-Za-z][\w-]*/)) return "attributeName";
    if (stream.match(/^\d+(\.\d+)?\b/)) return "number";
    if (stream.match(/^(\|&?|&&?|\|\||;|>>?|<|\^)/)) return "operator";
    if (stream.match(/^[()[\]{}]/)) return "bracket";
    if (stream.match(/^[A-Za-z_][\w-]*/)) {
      return KEYWORDS.has(stream.current()) ? "keyword" : null;
    }
    stream.next();
    return null;
  },
  languageData: { commentTokens: { line: "#" } },
};
