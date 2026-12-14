import { AlertCircle, AlertTriangle, ChevronDown, ChevronRight, Info } from "lucide-react";
import { useMemo, useState } from "react";
import { FileIcon } from "../../lib/fileIcons";
import { basename, dirname } from "../../lib/paths";
import { openLocation, useLsp, type LspDiagnostic, type ProblemEntry } from "../../lsp/manager";
import { useWorkspace } from "../../state/workspace";

function SeverityIcon({ severity }: { severity: number | undefined }) {
  const sev = severity ?? 1;
  if (sev === 1) return <AlertCircle size={14} className="problems__icon is-error" aria-label="Error" />;
  if (sev === 2) return <AlertTriangle size={14} className="problems__icon is-warning" aria-label="Warning" />;
  return <Info size={14} className="problems__icon is-info" aria-label={sev === 3 ? "Information" : "Hint"} />;
}

const byPosition = (a: LspDiagnostic, b: LspDiagnostic) =>
  (a.severity ?? 1) - (b.severity ?? 1) || a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character;

/** Problems reported by language servers, grouped by file. */
export function ProblemsView() {
  const problems = useLsp((s) => s.problems);
  const anyServer = useLsp((s) => Object.values(s.servers).some((x) => x.status === "running"));
  const root = useWorkspace((s) => s.root);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const files = useMemo(
    () =>
      Object.values(problems)
        .filter((p) => p.path)
        .sort((a, b) => Math.min(...a.diagnostics.map((d) => d.severity ?? 1)) - Math.min(...b.diagnostics.map((d) => d.severity ?? 1)) || a.path!.localeCompare(b.path!)),
    [problems],
  );

  if (!files.length) {
    return (
      <div className="problems problems--empty" data-problems-empty>
        {anyServer
          ? "No problems have been reported."
          : "Problems are reported by language servers, and none is running. Start one from the status bar or with “Language Server: Start for Active File”."}
      </div>
    );
  }

  const rel = (p: ProblemEntry) => {
    const dir = dirname(p.path!);
    return root && dir.startsWith(root) ? dir.slice(root.length + 1) : dir;
  };

  return (
    <div className="problems" role="tree" aria-label="Problems">
      {files.map((p) => {
        const isCollapsed = collapsed[p.uri];
        return (
          <div key={p.uri} role="treeitem" aria-expanded={!isCollapsed} data-problem-file={p.path}>
            <button type="button" className="problems__file" onClick={() => setCollapsed((c) => ({ ...c, [p.uri]: !isCollapsed }))}>
              {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
              <FileIcon path={p.path!} size={14} />
              <span className="problems__name">{basename(p.path!)}</span>
              <span className="problems__dir">{rel(p)}</span>
              <span className="problems__count">{p.diagnostics.length}</span>
            </button>
            {!isCollapsed &&
              [...p.diagnostics].sort(byPosition).map((d, i) => (
                <button
                  key={i}
                  type="button"
                  className="problems__row"
                  data-problem
                  onClick={() => void openLocation(p.path!, d.range)}
                  title={d.message}
                >
                  <SeverityIcon severity={d.severity} />
                  <span className="problems__message">{d.message}</span>
                  {d.source && (
                    <span className="problems__source">
                      {d.source}
                      {d.code !== undefined ? `(${d.code})` : ""}
                    </span>
                  )}
                  <span className="problems__pos">
                    [Ln {d.range.start.line + 1}, Col {d.range.start.character + 1}]
                  </span>
                </button>
              ))}
          </div>
        );
      })}
    </div>
  );
}
