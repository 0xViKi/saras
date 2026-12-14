import { Button } from "@saras/ui";
import { Copy, FileInput, Replace } from "lucide-react";
import type { ReactNode } from "react";
import { useToolSource, sourceText, applyToSource, copyText } from "../../tools/source";
import { getDoc, docTitle } from "../../documents";

export function Section({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="tool__section">
      <header className="tool__section-head">
        <h3>{title}</h3>
        {actions && <div className="tool__actions">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

export function CopyButton({ text, label = "Copy", what }: { text: string; label?: string; what?: string }) {
  return (
    <Button size="sm" variant="ghost" icon={<Copy size={13} />} disabled={!text} onClick={() => copyText(text, what)}>
      {label}
    </Button>
  );
}

/** "Use selection" for an input fed from the last text editor. */
export function UseSourceButton({ onText }: { onText: (text: string) => void }) {
  const id = useToolSource((s) => s.docId);
  const doc = id ? getDoc(id) : undefined;
  return (
    <Button
      size="sm"
      variant="ghost"
      icon={<FileInput size={13} />}
      disabled={!doc}
      title={doc ? `Selected text of ${docTitle(doc)} (all of it if nothing is selected)` : "Open a document first"}
      onClick={() => {
        const t = sourceText();
        if (t) onText(t.text);
      }}
    >
      From editor
    </Button>
  );
}

export function ApplyButton({ text, label }: { text: string; label: string }) {
  const id = useToolSource((s) => s.docId);
  const doc = id ? getDoc(id) : undefined;
  return (
    <Button
      size="sm"
      variant="ghost"
      icon={<Replace size={13} />}
      disabled={!doc || !text}
      title={doc ? `Replace the selection in ${docTitle(doc)} (or all of it)` : "Open a document first"}
      onClick={() => applyToSource(text, label)}
    >
      Apply to editor
    </Button>
  );
}

export function KeyValueTable({ rows }: { rows: { label: ReactNode; value: string; note?: ReactNode }[] }) {
  return (
    <table className="tool__table">
      <tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            <th>{r.label}</th>
            <td>
              <code className="tool__value" data-value>
                {r.value}
              </code>
              {r.note}
            </td>
            <td className="tool__copy">
              <CopyButton text={r.value} label="" />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
