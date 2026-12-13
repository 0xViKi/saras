import { EditorSelection, symbolPathAt, type DocSymbol } from "@saras/editor";
import { ListTree } from "lucide-react";
import { EmptyState } from "@saras/ui";
import { docTitle, useDocs } from "../../documents";
import { registry } from "../../state/docRegistry";
import { useEditorStatus } from "../../state/editorStatus";
import { useOutline } from "../../state/outline";
import { SymbolIcon } from "./SymbolIcon";

/** Reveal a symbol in the focused editor. */
export function revealSymbol(sym: DocSymbol): void {
  const view = registry.activeView();
  if (!view) return;
  view.dispatch({ selection: EditorSelection.cursor(sym.nameFrom), scrollIntoView: true });
  view.focus();
}

export function Outline() {
  const { docId, symbols, supported } = useOutline();
  const doc = useDocs((s) => (docId ? s.docs[docId] : undefined));
  const head = useEditorStatus((s) => s.head);
  const current = new Set(symbolPathAt(symbols, head).map((s) => s.from));

  let body: React.ReactNode;
  if (!doc) {
    body = <EmptyState icon={<ListTree size={26} strokeWidth={1.4} />} title="No editor open">Open a file to see its outline.</EmptyState>;
  } else if (!supported) {
    body = (
      <EmptyState icon={<ListTree size={26} strokeWidth={1.4} />} title="No outline for this language">
        {doc.languageId} is highlighted with a simple tokenizer, which does not provide symbols.
      </EmptyState>
    );
  } else if (symbols.length === 0) {
    body = <EmptyState icon={<ListTree size={26} strokeWidth={1.4} />} title="No symbols found" />;
  } else {
    body = (
      <ul className="outline__list" role="tree" aria-label={`Outline of ${docTitle(doc)}`}>
        {symbols.map((sym) => (
          <li key={`${sym.from}:${sym.name}`} role="treeitem" aria-selected={current.has(sym.from)}>
            <button
              type="button"
              className={`outline__item ${current.has(sym.from) ? "is-current" : ""}`}
              style={{ paddingLeft: 12 + (sym.kind === "heading" ? sym.level - 1 : sym.depth) * 14 }}
              onClick={() => revealSymbol(sym)}
              title={`${sym.kind}, line ${sym.line}`}
            >
              <SymbolIcon kind={sym.kind} />
              <span className="outline__name">{sym.name}</span>
              <span className="outline__line">{sym.line}</span>
            </button>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <section className="outline" data-focus-zone="outline" aria-label="Outline">
      <header className="sidebar__header">
        <span className="sidebar__title">Outline</span>
      </header>
      <div className="outline__body">{body}</div>
    </section>
  );
}
