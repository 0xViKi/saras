import type { StreamParser, StringStream } from "@codemirror/language";

/** Windows Batch / CMD scripts (.bat, .cmd). A tokenizer for highlighting
 *  only: comments, labels, keywords, variables, strings and redirections. */

const KEYWORDS = new Set(
  [
    "if", "else", "for", "in", "do", "goto", "call", "exit", "not", "exist", "defined", "errorlevel",
    "equ", "neq", "lss", "leq", "gtr", "geq", "setlocal", "endlocal", "enabledelayedexpansion",
    "enableextensions", "disabledelayedexpansion", "shift", "pause", "rem",
  ].map((k) => k.toLowerCase()),
);

const BUILTINS = new Set(
  [
    "echo", "set", "cd", "chdir", "pushd", "popd", "copy", "xcopy", "robocopy", "move", "del", "erase",
    "md", "mkdir", "rd", "rmdir", "ren", "rename", "type", "dir", "cls", "start", "title", "color",
    "choice", "timeout", "where", "findstr", "find", "sort", "more", "assoc", "ftype", "path", "prompt",
    "ver", "vol", "mklink", "attrib", "tasklist", "taskkill",
  ],
);

interface State {
  lineStart: boolean;
}

function variable(stream: StringStream): boolean {
  // %VAR%, %~dp0, %1, !VAR!
  if (stream.match(/^%%~?[a-zA-Z]/) || stream.match(/^%~[a-zA-Z]*[0-9]/) || stream.match(/^%[0-9*]/)) return true;
  if (stream.match(/^%[^%\s]+%/) || stream.match(/^![^!\s]+!/)) return true;
  return false;
}

export const batch: StreamParser<State> = {
  name: "batch",
  startState: () => ({ lineStart: true }),
  token(stream, state) {
    if (stream.sol()) state.lineStart = true;
    if (stream.eatSpace()) return null;
    const atStart = state.lineStart;
    state.lineStart = false;

    if (atStart) {
      if (stream.match(/^(rem)(\s|$)/i) || stream.match(/^::/)) {
        stream.skipToEnd();
        return "comment";
      }
      if (stream.match(/^:[A-Za-z0-9_.-]+/)) return "labelName";
      if (stream.eat("@")) {
        state.lineStart = true;
        return "meta";
      }
    }
    if (variable(stream)) return "variableName.special";
    if (stream.peek() === '"') {
      stream.next();
      while (!stream.eol()) {
        if (variable(stream)) continue;
        if (stream.next() === '"') break;
      }
      return "string";
    }
    if (stream.match(/^\d+>&?\d?/) || stream.match(/^(>>?|<|\|\|?|&&?)/)) return "operator";
    if (stream.match(/^[()]/)) {
      if (stream.current() === "(") state.lineStart = true;
      return "bracket";
    }
    if (stream.match(/^-?\d+\b/)) return "number";
    if (stream.match(/^[A-Za-z_][\w.-]*/)) {
      const word = stream.current().toLowerCase();
      if (KEYWORDS.has(word)) {
        if (word === "do" || word === "else") state.lineStart = true;
        return "keyword";
      }
      if (BUILTINS.has(word)) return "builtin";
      return null;
    }
    stream.next();
    return null;
  },
  languageData: { commentTokens: { line: "REM" } },
};
