import { IconButton } from "@saras/ui";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { togglePanelMaximized, useLayout } from "../../state/layout";
import { TerminalView, TerminalActions } from "./TerminalView";
import { ProblemsView } from "./ProblemsView";
import { problemCounts, useLsp } from "../../lsp/manager";

/** The bottom panel. Views are tabs along its top edge. */
export function Panel() {
  const { panelView, panelMaximized } = useLayout();
  const problems = useLsp((s) => s.problems);
  const counts = problemCounts(problems);
  const total = counts.errors + counts.warnings + counts.other;
  const tab = (view: typeof panelView, label: React.ReactNode) => (
    <button
      type="button"
      role="tab"
      aria-selected={panelView === view}
      className={`panel__view-tab${panelView === view ? " is-active" : ""}`}
      data-panel-tab={view}
      onClick={() => useLayout.setState({ panelView: view })}
    >
      {label}
    </button>
  );
  return (
    <section className="panel" aria-label="Panel">
      <header className="panel__header">
        <div className="panel__views" role="tablist">
          {tab(
            "problems",
            <>
              Problems{total > 0 && <span className="panel__badge">{total}</span>}
            </>,
          )}
          {tab("terminal", "Terminal")}
        </div>
        <div className="panel__actions">
          {panelView === "terminal" && <TerminalActions />}
          <IconButton
            label={panelMaximized ? "Restore Panel Size" : "Maximize Panel"}
            size="sm"
            onClick={togglePanelMaximized}
          >
            {panelMaximized ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
          </IconButton>
          <IconButton label="Hide Panel" size="sm" onClick={() => useLayout.setState({ panelVisible: false, panelMaximized: false })}>
            <X size={15} />
          </IconButton>
        </div>
      </header>
      <div className="panel__body">
        {/* The terminal stays mounted so its screens keep their state. */}
        <div className="panel__view" hidden={panelView !== "terminal"}>
          <TerminalView />
        </div>
        {panelView === "problems" && <ProblemsView />}
      </div>
    </section>
  );
}
