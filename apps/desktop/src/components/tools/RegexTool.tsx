import { useToolState } from "../../tools/toolState";
import { TextInput } from "@saras/ui";
import { Fragment, useEffect, useMemo, useState } from "react";
import { evalRegex } from "../../tools/regexClient";
import type { RegexResult } from "../../tools/regex";
import { ApplyButton, CopyButton, Section, UseSourceButton } from "./common";

const FLAGS: { flag: string; title: string }[] = [
  { flag: "i", title: "Ignore case" },
  { flag: "m", title: "Multiline: ^ and $ match at line breaks" },
  { flag: "s", title: "Dot matches line breaks" },
  { flag: "u", title: "Unicode" },
  { flag: "g", title: "Global: replace every match (matches are always all listed)" },
];

/** Highlighting is limited so huge inputs stay responsive. */
const HIGHLIGHT_LIMIT = 200_000;

export function RegexTool() {
  const [pattern, setPattern] = useToolState("pattern", "(\\w+)@(\\w+)\\.com");
  const [flags, setFlags] = useToolState("flags", "g");
  const [text, setText] = useToolState("text", "Write to alice@example.com or bob@test.com.");
  const [replace, setReplace] = useToolState("replace", "");
  const [useReplace, setUseReplace] = useToolState("useReplace", false);
  const [result, setResult] = useState<RegexResult | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!pattern) {
      setResult(null);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      setBusy(true);
      void evalRegex({ pattern, flags, text, replace: useReplace ? replace : null }).then((r) => {
        if (!live || (!r.ok && r.error === "Superseded")) return;
        setResult(r);
        setBusy(false);
      });
    }, 150);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [pattern, flags, text, replace, useReplace]);

  const highlighted = useMemo(() => {
    if (!result?.ok || text.length > HIGHLIGHT_LIMIT) return null;
    const parts: { text: string; match: boolean }[] = [];
    let pos = 0;
    for (const m of result.matches) {
      if (m.end === m.index) continue;
      if (m.index > pos) parts.push({ text: text.slice(pos, m.index), match: false });
      parts.push({ text: text.slice(m.index, m.end), match: true });
      pos = m.end;
    }
    parts.push({ text: text.slice(pos), match: false });
    return parts;
  }, [result, text]);

  return (
    <div className="tool__grid">
      <div className="tool__controls">
        <span className="tool__regex-slash">/</span>
        <TextInput value={pattern} onChange={(e) => setPattern(e.target.value)} placeholder="Pattern" style={{ flex: 1, fontFamily: "var(--editor-font, monospace)" }} data-regex-pattern />
        <span className="tool__regex-slash">/{flags}</span>
        {FLAGS.map((f) => (
          <label key={f.flag} className="tool__check" title={f.title}>
            <input type="checkbox" checked={flags.includes(f.flag)} onChange={(e) => setFlags((cur) => (e.target.checked ? cur + f.flag : cur.replace(f.flag, "")))} />
            {f.flag}
          </label>
        ))}
      </div>
      {result && !result.ok && (
        <div className="tool__error" role="alert" data-regex-error>
          {result.error}
        </div>
      )}
      {result?.ok && result.slow && (
        <div className="tool__error" role="alert" data-regex-warning>
          Slow match: one attempt took over a quarter of a second. The engine may have given up on heavy backtracking, so matches can be missing. Simplify nested quantifiers such as (a+)+.
        </div>
      )}
      <Section title="Test text" actions={<UseSourceButton onText={setText} />}>
        <textarea className="tool__textarea tool__textarea--short" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} data-regex-text />
        {highlighted && (
          <pre className="tool__highlight" aria-label="Matches highlighted">
            {highlighted.map((p, i) => (p.match ? <mark key={i}>{p.text}</mark> : <Fragment key={i}>{p.text}</Fragment>))}
          </pre>
        )}
      </Section>
      <Section title={result?.ok ? `${result.matches.length}${result.truncated ? "+" : ""} match${result.matches.length === 1 ? "" : "es"}${busy ? "…" : ""} · ${result.ms.toFixed(1)} ms` : "Matches"}>
        {result?.ok && result.matches.length > 0 && (
          <div className="tool__scroll">
            <table className="tool__table tool__table--matches" data-regex-matches>
              <thead>
                <tr>
                  <th>#</th>
                  <th>At</th>
                  <th>Match</th>
                  <th>Groups</th>
                </tr>
              </thead>
              <tbody>
                {result.matches.slice(0, 500).map((m, i) => (
                  <tr key={i}>
                    <td>{i + 1}</td>
                    <td>{m.index}</td>
                    <td>
                      <code>{m.text || "(empty)"}</code>
                    </td>
                    <td>
                      {m.groups.map((g, j) => {
                        const name = Object.entries(m.named).find(([, v]) => v === g)?.[0];
                        return (
                          <span key={j} className="tool__group">
                            {name ?? j + 1}: <code>{g ?? "—"}</code>
                          </span>
                        );
                      })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      <Section
        title="Replace"
        actions={
          useReplace && result?.ok && result.replaced !== null ? (
            <>
              <CopyButton text={result.replaced} />
              <ApplyButton text={result.replaced} label="Replacement" />
            </>
          ) : undefined
        }
      >
        <div className="tool__controls">
          <label className="tool__check">
            <input type="checkbox" checked={useReplace} onChange={(e) => setUseReplace(e.target.checked)} /> Replace with
          </label>
          <TextInput value={replace} onChange={(e) => setReplace(e.target.value)} placeholder="$1, $<name>, $&" disabled={!useReplace} style={{ flex: 1 }} />
        </div>
        {useReplace && result?.ok && result.replaced !== null && <textarea className="tool__textarea tool__textarea--short" value={result.replaced} readOnly data-regex-replaced />}
      </Section>
      <p className="tool__muted">JavaScript regular expression syntax. Patterns run in a background worker and are stopped after 2 seconds.</p>
    </div>
  );
}
