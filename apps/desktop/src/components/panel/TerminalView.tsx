import "@xterm/xterm/css/xterm.css";
import { ContextMenu, IconButton, type MenuItem } from "@saras/ui";
import { ChevronDown, Columns2, Plus, SquareTerminal, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { shortcutFor } from "../../commands/keyboard";
import {
  attachTerminal,
  clearTerminal,
  closePane,
  closeTab,
  copyTerminalSelection,
  loadShells,
  newTerminal,
  pasteIntoTerminal,
  selectAllInTerminal,
  selectPane,
  selectTab,
  useTerminals,
  type TerminalPane,
} from "../../state/terminal";
import { reportError } from "../../state/ui";

function PaneHost({ pane, active, onMenu }: { pane: TerminalPane; active: boolean; onMenu: (x: number, y: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => (ref.current ? attachTerminal(pane.key, ref.current) : undefined), [pane.key]);
  return (
    <div
      className={`terminal-pane ${active ? "is-active" : ""}`}
      data-terminal-pane={pane.key}
      data-status={pane.status}
      onFocusCapture={() => selectPane(pane.key)}
      onMouseDown={() => selectPane(pane.key)}
      onContextMenu={(e) => {
        e.preventDefault();
        selectPane(pane.key);
        onMenu(e.clientX, e.clientY);
      }}
    >
      <div ref={ref} className="terminal-pane__host" />
    </div>
  );
}

export function TerminalView() {
  const { tabs, activeTab } = useTerminals();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const tab = tabs.find((t) => t.id === activeTab);

  if (tabs.length === 0) {
    return (
      <div className="terminal-empty">
        <SquareTerminal size={28} />
        <p>No terminal is open.</p>
        <button type="button" className="ui-btn ui-btn--primary ui-btn--sm" onClick={() => void newTerminal()}>
          New Terminal
        </button>
      </div>
    );
  }

  const items: MenuItem[] = [
    { id: "copy", label: "Copy", shortcut: shortcutFor("terminal.copy"), onSelect: () => void copyTerminalSelection() },
    { id: "paste", label: "Paste", shortcut: shortcutFor("terminal.paste"), onSelect: () => void pasteIntoTerminal() },
    { id: "selectAll", label: "Select All", onSelect: selectAllInTerminal },
    { kind: "separator" },
    { id: "clear", label: "Clear", onSelect: clearTerminal },
    { id: "split", label: "Split Terminal", shortcut: shortcutFor("terminal.split"), onSelect: () => void newTerminal({ split: true }) },
    { id: "kill", label: "Kill Terminal", danger: true, onSelect: () => tab && closePane(tab.activePane) },
  ];

  return (
    <div className="terminal-view">
      <div className="terminal-view__panes">
        {tabs.map((t) => (
          <div key={t.id} className="terminal-view__tab" hidden={t.id !== activeTab}>
            {t.panes.map((p) => (
              <PaneHost key={p.key} pane={p} active={t.activePane === p.key} onMenu={(x, y) => setMenu({ x, y })} />
            ))}
          </div>
        ))}
      </div>
      {tabs.length > 1 && (
        <ul className="terminal-view__list" aria-label="Terminals">
          {tabs.map((t, i) => (
            <li key={t.id}>
              <button
                type="button"
                className={`terminal-view__item ${t.id === activeTab ? "is-active" : ""}`}
                onClick={() => selectTab(t.id)}
                title={t.panes.map((p) => `${p.name}${p.cwd ? ` — ${p.cwd}` : ""}`).join("\n")}
              >
                <SquareTerminal size={13} />
                <span>
                  {i + 1}: {t.panes.map((p) => p.name).join(", ")}
                </span>
                {t.panes.some((p) => p.status === "exited" || p.status === "failed") && <em>exited</em>}
              </button>
              <IconButton label="Kill Terminal" size="sm" className="terminal-view__close" onClick={() => closeTab(t.id)}>
                <X size={12} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
    </div>
  );
}

/** New / split / kill buttons and the shell picker for the panel header. */
export function TerminalActions() {
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const hasTerminal = useTerminals((s) => s.tabs.length > 0);
  const openShellMenu = async (x: number, y: number) => {
    try {
      const shells = await loadShells();
      setMenu({
        x,
        y,
        items: shells.length
          ? shells.map((s) => ({
              id: s.id,
              label: `${s.name}${s.isDefault ? " (default)" : ""}`,
              onSelect: () => void newTerminal({ shell: s.id }),
            }))
          : [{ id: "none", label: "No shells found", disabled: true, onSelect: () => undefined }],
      });
    } catch (err) {
      reportError("Could not list shells", err);
    }
  };
  return (
    <>
      <IconButton label={`New Terminal${shortcutFor("workbench.newTerminal") ? ` (${shortcutFor("workbench.newTerminal")})` : ""}`} size="sm" onClick={() => void newTerminal()}>
        <Plus size={15} />
      </IconButton>
      <IconButton
        label="Choose Shell"
        size="sm"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          void openShellMenu(r.left, r.bottom + 2);
        }}
      >
        <ChevronDown size={15} />
      </IconButton>
      <IconButton label="Split Terminal" size="sm" disabled={!hasTerminal} onClick={() => void newTerminal({ split: true })}>
        <Columns2 size={15} />
      </IconButton>
      <IconButton
        label="Kill Terminal"
        size="sm"
        disabled={!hasTerminal}
        onClick={() => {
          const s = useTerminals.getState();
          if (s.activeTab) closeTab(s.activeTab);
        }}
      >
        <Trash2 size={15} />
      </IconButton>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </>
  );
}
