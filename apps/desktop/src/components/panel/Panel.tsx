import { IconButton } from "@saras/ui";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { togglePanelMaximized, useLayout } from "../../state/layout";
import { TerminalView, TerminalActions } from "./TerminalView";

/** The bottom panel. Views are tabs along its top edge. */
export function Panel() {
  const { panelView, panelMaximized } = useLayout();
  return (
    <section className="panel" aria-label="Panel">
      <header className="panel__header">
        <div className="panel__views" role="tablist">
          <button type="button" role="tab" aria-selected={panelView === "terminal"} className="panel__view-tab is-active">
            Terminal
          </button>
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
      <div className="panel__body">{panelView === "terminal" && <TerminalView />}</div>
    </section>
  );
}
