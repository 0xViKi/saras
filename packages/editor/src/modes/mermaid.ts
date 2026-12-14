import type { StreamParser } from "@codemirror/language";

/** Mermaid diagram source (.mmd, .mermaid). A tokenizer for highlighting
 *  only: diagram types, keywords, arrows, labels, comments and directives. */

const DIAGRAMS = new Set([
  "graph", "flowchart", "sequenceDiagram", "classDiagram", "classDiagram-v2", "stateDiagram", "stateDiagram-v2",
  "erDiagram", "gantt", "journey", "pie", "mindmap", "timeline", "gitGraph", "quadrantChart", "requirementDiagram",
  "C4Context", "C4Container", "C4Component", "C4Dynamic", "C4Deployment", "sankey-beta", "xychart-beta", "block-beta",
  "packet-beta", "architecture-beta", "kanban", "radar-beta", "treemap-beta",
]);

const KEYWORDS = new Set([
  "subgraph", "end", "direction", "TB", "TD", "BT", "RL", "LR", "participant", "actor", "as", "loop", "alt", "else",
  "opt", "par", "and", "critical", "break", "rect", "note", "Note", "over", "left", "right", "of", "activate",
  "deactivate", "autonumber", "class", "classDef", "style", "linkStyle", "click", "state", "title", "section",
  "dateFormat", "axisFormat", "excludes", "includes", "todayMarker", "tickInterval", "weekday", "done", "active",
  "crit", "milestone", "after", "accTitle", "accDescr", "box", "create", "destroy", "namespace", "commit", "branch",
  "checkout", "merge", "showData", "root",
]);

export const mermaid: StreamParser<{ start: boolean }> = {
  name: "mermaid",
  startState: () => ({ start: true }),
  token(stream, state) {
    if (stream.sol()) state.start = true;
    if (stream.eatSpace()) return null;
    if (stream.match(/^%%\{.*\}%%/)) return "meta";
    if (stream.match(/^%%.*/)) return "comment";
    if (stream.match(/^"[^"]*"?/)) return "string";
    if (stream.match(/^(<<-+>>|<<-+|-+>>|-->>|->>|--[x)]|-[x)]|<?[-=.]+[->ox]|[ox<]?--+|==+>?|-\.+->?|~~~|\|\|--|\}o--|\|o--|o\{|\}\||\|\{|\.\.>?|\*--|o--|<\|--|--\|>)/)) return "operator";
    if (stream.match(/^\|[^|]*\|/)) return "string";
    if (stream.match(/^:{1,3}/)) return "punctuation";
    if (stream.match(/^[[\](){}>]+/)) return "bracket";
    if (stream.match(/^\d+(\.\d+)?/)) return "number";
    const word = stream.match(/^[A-Za-z_][\w-]*/) as RegExpMatchArray | null;
    if (word) {
      const w = word[0];
      const first = state.start;
      state.start = false;
      if (first && DIAGRAMS.has(w)) return "keyword";
      if (KEYWORDS.has(w)) return "keyword";
      return "variableName";
    }
    state.start = false;
    stream.next();
    return null;
  },
  languageData: { commentTokens: { line: "%%" } },
};
