import { symbolPathAt } from "@saras/editor";
import { ChevronRight } from "lucide-react";
import { Fragment } from "react";
import { docTitle, type DocMeta } from "../../documents";
import { FileIcon } from "../../lib/fileIcons";
import { relative } from "../../lib/paths";
import { useEditorStatus } from "../../state/editorStatus";
import { useOutline } from "../../state/outline";
import { useWorkspace } from "../../state/workspace";
import { revealSymbol } from "../outline/Outline";
import { SymbolIcon } from "../outline/SymbolIcon";

/** Path of the file and, in the focused group, the symbols around the
 *  cursor. */
export function Breadcrumbs({ doc, focused }: { doc: DocMeta; focused: boolean }) {
  const root = useWorkspace((s) => s.root);
  const outline = useOutline();
  const head = useEditorStatus((s) => s.head);
  const rel = doc.path ? (root && relative(root, doc.path)) || doc.path : docTitle(doc);
  const parts = rel.split(/[\\/]/).filter(Boolean);
  const symbols = focused && outline.docId === doc.id ? symbolPathAt(outline.symbols, head) : [];
  return (
    <nav className="breadcrumbs" aria-label="Breadcrumbs">
      {parts.map((p, i) => (
        <Fragment key={`p${i}`}>
          {i > 0 && <ChevronRight size={12} className="breadcrumbs__sep" />}
          <span className={`breadcrumbs__item ${i === parts.length - 1 ? "is-file" : ""}`}>
            {i === parts.length - 1 && <FileIcon path={doc.path ?? "untitled.txt"} size={13} />}
            {p}
          </span>
        </Fragment>
      ))}
      {symbols.map((s) => (
        <Fragment key={`s${s.from}`}>
          <ChevronRight size={12} className="breadcrumbs__sep" />
          <button type="button" className="breadcrumbs__item breadcrumbs__symbol" onClick={() => revealSymbol(s)}>
            <SymbolIcon kind={s.kind} size={13} />
            {s.name}
          </button>
        </Fragment>
      ))}
    </nav>
  );
}
