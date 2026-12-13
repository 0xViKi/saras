import { ensureSyntaxTree, language, StreamLanguage } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

/** A named definition found in the syntax tree. */
export interface DocSymbol {
  name: string;
  /** Markdown heading level (1-6); 0 for other symbols. */
  level: number;
  kind: SymbolKind;
  /** Start of the definition (for navigation). */
  from: number;
  /** End of the definition (for "which symbol holds the cursor"). */
  to: number;
  /** Position of the name itself. */
  nameFrom: number;
  line: number;
  /** Nesting depth among symbols (0 = top level). */
  depth: number;
  /** Names of enclosing symbols, outermost first. */
  container: string[];
}

export type SymbolKind =
  | "function"
  | "method"
  | "class"
  | "interface"
  | "type"
  | "enum"
  | "module"
  | "variable"
  | "constant"
  | "property"
  | "heading"
  | "selector";

/** Syntax node names (across Lezer grammars) that define something. */
const DEFINITIONS: Record<string, SymbolKind> = {
  // JavaScript / TypeScript
  FunctionDeclaration: "function",
  ClassDeclaration: "class",
  MethodDeclaration: "method",
  InterfaceDeclaration: "interface",
  TypeAliasDeclaration: "type",
  EnumDeclaration: "enum",
  NamespaceDeclaration: "module",
  // Rust
  FunctionItem: "function",
  StructItem: "class",
  EnumItem: "enum",
  TraitItem: "interface",
  ImplItem: "class",
  ModItem: "module",
  TypeItem: "type",
  ConstItem: "constant",
  StaticItem: "constant",
  MacroRulesItem: "function",
  // Python
  FunctionDefinition: "function",
  ClassDefinition: "class",
  // Go
  FunctionDecl: "function",
  MethodDecl: "method",
  TypeSpec: "type",
  // Java, C and C++
  ConstructorDeclaration: "method",
  StructSpecifier: "class",
  ClassSpecifier: "class",
  EnumSpecifier: "enum",
  NamespaceDefinition: "module",
  // CSS
  RuleSet: "selector",
};

const HEADING = /^(ATXHeading|SetextHeading)\d$/;

const NAME_NODES = new Set([
  "VariableDefinition",
  "Definition",
  "TypeDefinition",
  "PropertyDefinition",
  "BoundIdentifier",
  "TypeIdentifier",
  "Identifier",
  "FieldIdentifier",
  "VariableName",
  "Name",
  "PropertyName",
]);

function nameOf(state: EditorState, node: SyntaxNode, kind: SymbolKind): { name: string; from: number } | null {
  if (kind === "selector") {
    const sel = node.firstChild;
    if (!sel) return null;
    const text = state.sliceDoc(sel.from, Math.min(sel.to, sel.from + 120)).replace(/\s+/g, " ").trim();
    return text ? { name: text, from: sel.from } : null;
  }
  if (kind === "class" && node.name === "ImplItem") {
    // `impl Trait for Type` / `impl Type`: use the text up to the body.
    const body = node.getChild("DeclarationList");
    const text = state.sliceDoc(node.from, body ? body.from : node.to).replace(/\s+/g, " ").trim();
    return { name: text, from: node.from };
  }
  // Breadth-first over the first two levels: names are direct children in
  // most grammars, or one level down (Go's TypeSpec, C's declarators).
  let level: SyntaxNode[] = [];
  for (let c = node.firstChild; c; c = c.nextSibling) level.push(c);
  for (let depth = 0; depth < 3 && level.length; depth++) {
    const found = level.find((c) => NAME_NODES.has(c.name));
    if (found) return { name: state.sliceDoc(found.from, found.to), from: found.from };
    const next: SyntaxNode[] = [];
    for (const n of level) {
      // Do not look inside bodies or parameter lists.
      if (/Body|Block|ParamList|Parameters|ArgList|DeclarationList/.test(n.name)) continue;
      for (let c = n.firstChild; c; c = c.nextSibling) next.push(c);
    }
    level = next;
  }
  return null;
}

/** Top-level `const`/`let` and `export const` declarations in JS/TS. */
function variableSymbol(state: EditorState, node: SyntaxNode): { name: string; from: number } | null {
  if (node.name !== "VariableDeclaration") return null;
  const parent = node.parent;
  const top = parent && (parent.name === "Script" || (parent.name === "ExportDeclaration" && parent.parent?.name === "Script"));
  if (!top) return null;
  const def = node.getChild("VariableDefinition");
  return def ? { name: state.sliceDoc(def.from, def.to), from: def.from } : null;
}

/**
 * Symbols defined in a document, in document order. Uses the Lezer syntax
 * tree, so languages without a full parser (legacy stream modes) yield no
 * symbols. Parsing is bounded by `timeoutMs`; if the tree is not complete
 * in time, symbols from the parsed part are returned.
 */
export function documentSymbols(state: EditorState, timeoutMs = 200): DocSymbol[] {
  const tree = ensureSyntaxTree(state, state.doc.length, timeoutMs);
  if (!tree) return [];
  const out: DocSymbol[] = [];
  const stack: { to: number; name: string; kind: SymbolKind }[] = [];
  tree.iterate({
    enter: (ref) => {
      const node = ref.node;
      let kind: SymbolKind | undefined = DEFINITIONS[node.name];
      let found: { name: string; from: number } | null = null;
      if (HEADING.test(node.name)) {
        kind = "heading";
        const text = state.sliceDoc(node.from, node.to).replace(/^#+\s*/, "").split("\n")[0]!.trim();
        found = text ? { name: text, from: node.from } : null;
      } else if (kind) {
        found = nameOf(state, node, kind);
      } else {
        found = variableSymbol(state, node);
        if (found) kind = state.sliceDoc(node.from, node.from + 5) === "const" ? "constant" : "variable";
      }
      if (!kind || !found) return;
      while (stack.length && stack[stack.length - 1]!.to <= node.from) stack.pop();
      // Markdown headings nest by level, not by syntax.
      const container = kind === "heading" ? [] : stack.map((s) => s.name);
      const level = kind === "heading" ? Number(/\d$/.exec(node.name)?.[0] ?? 1) : 0;
      out.push({
        name: found.name,
        level,
        // A function directly inside a class is a method (Python, Rust impl).
        kind: kind === "function" && /class|interface/.test(stack.at(-1)?.kind ?? "") ? "method" : kind,
        from: node.from,
        to: node.to,
        nameFrom: found.from,
        line: state.doc.lineAt(node.from).number,
        depth: container.length,
        container,
      });
      if (kind !== "heading") stack.push({ to: node.to, name: found.name, kind });
    },
  });
  return out;
}

/** The chain of symbols enclosing `pos`, outermost first. For Markdown,
 *  the chain is the heading path (by heading level). */
export function symbolPathAt(symbols: readonly DocSymbol[], pos: number): DocSymbol[] {
  if (symbols.length && symbols.every((s) => s.kind === "heading")) {
    // Headings own the text up to the next heading of the same or higher level.
    const path: { sym: DocSymbol; level: number }[] = [];
    symbols.forEach((sym) => {
      if (sym.from > pos) return;
      const level = sym.level;
      while (path.length && path[path.length - 1]!.level >= level) path.pop();
      path.push({ sym, level });
    });
    return path.map((p) => p.sym);
  }
  return symbols.filter((s) => s.from <= pos && pos <= s.to);
}

/** Whether the document's language has a full syntax tree (stream-based
 *  legacy modes only tokenize, so they yield no symbols). */
export function supportsSymbols(state: EditorState): boolean {
  const lang = state.facet(language);
  return !!lang && !(lang instanceof StreamLanguage);
}
