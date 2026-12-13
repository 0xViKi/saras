import { snippetCompletion, type Completion, type CompletionSource } from "@codemirror/autocomplete";
import { EditorState, Facet, type Extension } from "@codemirror/state";

/** Whether language snippets are offered. Read by the snippet source, so
 *  the setting can change without reloading the language. */
export const snippetsEnabled = Facet.define<boolean, boolean>({
  combine: (values) => (values.length ? values[values.length - 1]! : true),
});

/** Snippet templates use CodeMirror's syntax: `${name}` or `${1:name}` for
 *  fields and `${}` for the final cursor position. JavaScript, TypeScript
 *  and a few others already ship snippets with their language package, so
 *  they are not repeated here. */
type SnippetDef = [label: string, template: string, detail: string];

const C_LIKE: SnippetDef[] = [
  ["if", "if (${condition}) {\n\t${}\n}", "if statement"],
  ["ifelse", "if (${condition}) {\n\t${}\n} else {\n\t\n}", "if / else"],
  ["while", "while (${condition}) {\n\t${}\n}", "while loop"],
  ["switch", "switch (${value}) {\n\tcase ${a}:\n\t\t${}\n\t\tbreak;\n\tdefault:\n\t\tbreak;\n}", "switch"],
];

const SNIPPETS: Record<string, SnippetDef[]> = {
  Rust: [
    ["fn", "fn ${name}(${}) {\n\t\n}", "function"],
    ["pfn", "pub fn ${name}(${}) {\n\t\n}", "public function"],
    ["struct", "struct ${Name} {\n\t${}\n}", "struct"],
    ["enum", "enum ${Name} {\n\t${}\n}", "enum"],
    ["impl", "impl ${Type} {\n\t${}\n}", "impl block"],
    ["match", "match ${value} {\n\t${pattern} => ${},\n}", "match"],
    ["test", "#[test]\nfn ${name}() {\n\t${}\n}", "test function"],
    ["for", "for ${item} in ${iter} {\n\t${}\n}", "for loop"],
    ["iflet", "if let ${Some(x)} = ${value} {\n\t${}\n}", "if let"],
  ],
  Go: [
    ["func", "func ${name}(${}) {\n\t\n}", "function"],
    ["iferr", "if err != nil {\n\treturn ${err}\n}", "error check"],
    ["for", "for ${i} := 0; ${i} < ${n}; ${i}++ {\n\t${}\n}", "for loop"],
    ["forr", "for ${_}, ${v} := range ${items} {\n\t${}\n}", "range loop"],
    ["struct", "type ${Name} struct {\n\t${}\n}", "struct type"],
    ["test", "func Test${Name}(t *testing.T) {\n\t${}\n}", "test function"],
  ],
  Python: [
    ["def", "def ${name}(${}):\n\tpass", "function"],
    ["class", "class ${Name}:\n\tdef __init__(self${}):\n\t\tpass", "class"],
    ["if", "if ${condition}:\n\t${pass}", "if statement"],
    ["for", "for ${item} in ${items}:\n\t${pass}", "for loop"],
    ["with", "with ${expr} as ${name}:\n\t${pass}", "with statement"],
    ["try", "try:\n\t${pass}\nexcept ${Exception} as ${e}:\n\t${}", "try / except"],
    ["main", 'if __name__ == "__main__":\n\t${main()}', "main guard"],
  ],
  C: [...C_LIKE, ["for", "for (int ${i} = 0; ${i} < ${n}; ${i}++) {\n\t${}\n}", "for loop"], ["main", "int main(int argc, char **argv) {\n\t${}\n\treturn 0;\n}", "main function"]],
  "C++": [
    ...C_LIKE,
    ["for", "for (int ${i} = 0; ${i} < ${n}; ${i}++) {\n\t${}\n}", "for loop"],
    ["forr", "for (auto& ${item} : ${items}) {\n\t${}\n}", "range-based for"],
    ["class", "class ${Name} {\npublic:\n\t${Name}();\n\t${}\n};", "class"],
    ["main", "int main(int argc, char** argv) {\n\t${}\n\treturn 0;\n}", "main function"],
  ],
  Java: [
    ...C_LIKE,
    ["for", "for (int ${i} = 0; ${i} < ${n}; ${i}++) {\n\t${}\n}", "for loop"],
    ["fore", "for (${Type} ${item} : ${items}) {\n\t${}\n}", "for-each loop"],
    ["main", "public static void main(String[] args) {\n\t${}\n}", "main method"],
    ["sout", "System.out.println(${});", "print line"],
  ],
  "C#": [
    ...C_LIKE,
    ["for", "for (int ${i} = 0; ${i} < ${n}; ${i}++)\n{\n\t${}\n}", "for loop"],
    ["foreach", "foreach (var ${item} in ${items})\n{\n\t${}\n}", "foreach loop"],
    ["prop", "public ${int} ${Name} { get; set; }", "auto property"],
    ["cw", "Console.WriteLine(${});", "write line"],
  ],
  PHP: [
    ["function", "function ${name}(${}) {\n\t\n}", "function"],
    ["foreach", "foreach (${$items} as ${$item}) {\n\t${}\n}", "foreach loop"],
    ["class", "class ${Name}\n{\n\t${}\n}", "class"],
  ],
  Ruby: [
    ["def", "def ${name}(${})\n\t\nend", "method"],
    ["class", "class ${Name}\n\t${}\nend", "class"],
    ["each", "${items}.each do |${item}|\n\t${}\nend", "each block"],
  ],
  Shell: [
    ["if", "if [ ${condition} ]; then\n\t${}\nfi", "if statement"],
    ["for", "for ${item} in ${items}; do\n\t${}\ndone", "for loop"],
    ["while", "while ${condition}; do\n\t${}\ndone", "while loop"],
    ["func", "${name}() {\n\t${}\n}", "function"],
    ["shebang", "#!/usr/bin/env bash\nset -euo pipefail\n${}", "bash header"],
  ],
  PowerShell: [
    ["function", "function ${Verb-Noun} {\n\tparam(${})\n\t\n}", "function"],
    ["foreach", "foreach (${$item} in ${$items}) {\n\t${}\n}", "foreach loop"],
    ["if", "if (${condition}) {\n\t${}\n}", "if statement"],
  ],
  Markdown: [
    ["code", "```${language}\n${}\n```", "code block"],
    ["link", "[${text}](${url})", "link"],
    ["table", "| ${A} | ${B} |\n| --- | --- |\n| ${} |  |", "table"],
  ],
  SQL: [
    ["sel", "SELECT ${columns}\nFROM ${table}\nWHERE ${condition};", "select"],
    ["ins", "INSERT INTO ${table} (${columns})\nVALUES (${});", "insert"],
    ["upd", "UPDATE ${table}\nSET ${column} = ${value}\nWHERE ${condition};", "update"],
    ["ct", "CREATE TABLE ${name} (\n\tid ${INTEGER} PRIMARY KEY,\n\t${}\n);", "create table"],
  ],
};
SNIPPETS.PostgreSQL = SNIPPETS.SQL!;
SNIPPETS.MySQL = SNIPPETS.SQL!;

export function snippetsFor(languageId: string): Completion[] {
  return (SNIPPETS[languageId] ?? []).map(([label, template, detail]) =>
    snippetCompletion(template, { label, detail, type: "snippet", boost: -1 }),
  );
}

function sourceFor(options: Completion[]): CompletionSource {
  return (context) => {
    if (!context.state.facet(snippetsEnabled)) return null;
    const word = context.matchBefore(/\w+/);
    if (!word || (word.from === word.to && !context.explicit)) return null;
    return { from: word.from, options, validFor: /^\w*$/ };
  };
}

/** Completion source with the snippets for a language, or nothing. */
export function snippetExtension(languageId: string): Extension {
  const options = snippetsFor(languageId);
  if (options.length === 0) return [];
  return EditorState.languageData.of(() => [{ autocomplete: sourceFor(options) }]);
}

export function hasSnippets(languageId: string): boolean {
  return (SNIPPETS[languageId]?.length ?? 0) > 0;
}
