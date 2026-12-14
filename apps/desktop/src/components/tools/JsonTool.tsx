import { useToolState } from "../../tools/toolState";
import { Button, VirtualList } from "@saras/ui";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";
import { runTransform } from "../../format/client";
import { errorLocation, flatten, formatPath, pathKey, pathsToDepth, type JsonRow } from "../../tools/jsonTree";
import { getSetting } from "../../settings/store";
import { reportError, toast } from "../../state/ui";
import { ApplyButton, CopyButton, Section, UseSourceButton } from "./common";
import { getDoc } from "../../documents";
import { sourceText, useToolSource } from "../../tools/source";

const MAX = 64 * 1024 * 1024;

function applyEdits(text: string, edits: { from: number; to: number; insert: string }[]): string {
  let out = text;
  for (const e of [...edits].sort((a, b) => b.from - a.from)) out = out.slice(0, e.from) + e.insert + out.slice(e.to);
  return out;
}

/** Start from the source editor when it holds a JSON document. */
function initialInput(): string {
  const id = useToolSource.getState().docId;
  const doc = id ? getDoc(id) : undefined;
  if (!doc || !/^JSON/i.test(doc.languageId)) return "";
  const src = sourceText();
  return src && src.text.length <= MAX ? src.text : "";
}

export function JsonTool() {
  const [input, setInput] = useToolState("input", initialInput);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<JsonRow | null>(null);
  const [output, setOutput] = useState<{ kind: string; text: string } | null>(null);

  const parsed = useMemo(() => {
    if (!input.trim()) return null;
    if (input.length > MAX) return { error: `The JSON is larger than ${MAX / 1024 / 1024} MB.` };
    try {
      return { value: JSON.parse(input) as unknown };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const loc = errorLocation(input, message);
      return { error: `${message}${loc && !/line \d+/.test(message) ? ` (line ${loc.line}, column ${loc.column})` : ""}` };
    }
  }, [input]);

  const tree = useMemo(() => (parsed && "value" in parsed ? flatten(parsed.value, expanded) : null), [parsed, expanded]);

  const toggle = (row: JsonRow) => {
    if (!row.expandable || row.depth === 0) return;
    const k = pathKey(row.path);
    setExpanded((cur) => {
      const next = new Set(cur);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  };

  const transform = async (op: "format" | "minify") => {
    try {
      const res = await runTransform(
        {
          op,
          language: "JSON",
          text: input,
          prettier: { printWidth: getSetting("format.printWidth"), tabWidth: getSetting("editor.tabSize"), useTabs: !getSetting("editor.insertSpaces"), semi: true, singleQuote: false, trailingComma: "none" },
        },
        op === "format" ? "Formatting JSON" : "Minifying JSON",
      );
      if (!res.ok) toast("warning", "Could not transform the JSON", res.error);
      else setOutput({ kind: op === "format" ? "Formatted" : "Minified", text: applyEdits(input, res.edits) });
    } catch (e) {
      reportError("Could not transform the JSON", e);
    }
  };

  return (
    <div className="tool__grid tool__grid--json">
      <Section
        title="JSON"
        actions={
          <>
            <UseSourceButton
              onText={(t) => {
                setInput(t);
                setExpanded(new Set());
                setOutput(null);
              }}
            />
            <Button size="sm" variant="ghost" disabled={!parsed || "error" in parsed} onClick={() => void transform("format")}>
              Format
            </Button>
            <Button size="sm" variant="ghost" disabled={!parsed || "error" in parsed} onClick={() => void transform("minify")}>
              Minify
            </Button>
          </>
        }
      >
        <textarea
          className="tool__textarea tool__textarea--short"
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
            setOutput(null);
          }}
          spellCheck={false}
          placeholder="Paste JSON, or take it from the editor"
          data-json-input
        />
        {parsed && "error" in parsed && (
          <div className="tool__error" role="alert" data-json-error>
            {parsed.error}
          </div>
        )}
      </Section>
      {output && (
        <Section
          title={output.kind}
          actions={
            <>
              <CopyButton text={output.text} />
              <ApplyButton text={output.text} label={`${output.kind} JSON`} />
            </>
          }
        >
          <textarea className="tool__textarea tool__textarea--short" value={output.text} readOnly data-json-output />
        </Section>
      )}
      {tree && parsed && "value" in parsed && (
        <Section
          title={`Tree · ${tree.rows.length.toLocaleString()} rows${tree.truncated ? " (truncated)" : ""}`}
          actions={
            <>
              {[1, 2, 3].map((d) => (
                <Button key={d} size="sm" variant="ghost" onClick={() => setExpanded(pathsToDepth(parsed.value, d))}>
                  Level {d}
                </Button>
              ))}
              <Button size="sm" variant="ghost" onClick={() => setExpanded(pathsToDepth(parsed.value, 64))}>
                Expand all
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setExpanded(new Set())}>
                Collapse
              </Button>
            </>
          }
        >
          {selected && (
            <div className="tool__controls tool__path">
              <code data-json-path>{formatPath(selected.path)}</code>
              <CopyButton text={formatPath(selected.path)} label="Copy path" />
            </div>
          )}
          <VirtualList
            className="tool__tree"
            items={tree.rows}
            rowHeight={22}
            getKey={(r) => pathKey(r.path)}
            role="tree"
            ariaLabel="JSON tree"
            renderRow={(r) => (
              <div
                className={`tool__tree-row${selected && pathKey(selected.path) === pathKey(r.path) ? " is-selected" : ""}`}
                style={{ paddingLeft: 8 + r.depth * 16 }}
                role="treeitem"
                aria-expanded={r.expandable ? r.expanded : undefined}
                data-json-row={formatPath(r.path)}
                onClick={() => {
                  setSelected(r);
                  toggle(r);
                }}
              >
                <span className="tool__tree-twisty">{r.expandable && r.depth > 0 ? r.expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} /> : null}</span>
                {r.key !== null && <span className="tool__tree-key">{typeof r.key === "number" ? r.key : JSON.stringify(r.key)}:</span>}
                <span className={`tool__tree-value is-${r.type}`}>{r.preview}</span>
              </div>
            )}
          />
        </Section>
      )}
    </div>
  );
}
