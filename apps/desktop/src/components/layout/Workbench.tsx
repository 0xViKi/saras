import { Splitter } from "@saras/ui";
import { EditorArea } from "../editor/EditorArea";
import { Explorer } from "../explorer/Explorer";
import { Outline } from "../outline/Outline";
import { SearchView } from "../search/SearchView";
import { ScmView } from "../scm/ScmView";
import { Overlays } from "../overlays/Overlays";
import { Panel } from "../panel/Panel";
import { PANEL_DEFAULT, PANEL_MIN, SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN, useLayout } from "../../state/layout";
import { ActivityBar } from "./ActivityBar";
import { StatusBar } from "./StatusBar";

export function Workbench() {
  const { sidebarVisible, sidebarWidth, sidebarView, zen, panelVisible, panelHeight, panelMaximized } = useLayout();
  const showSidebar = sidebarVisible && !zen;
  const showPanel = panelVisible && !zen;
  return (
    <div className={`workbench ${zen ? "is-zen" : ""}`}>
      <div className="workbench__main">
        {!zen && <ActivityBar />}
        {showSidebar && (
          <>
            <aside className="sidebar" style={{ width: sidebarWidth }}>
              {sidebarView === "explorer" && <Explorer />}
              {sidebarView === "search" && <SearchView />}
              {sidebarView === "scm" && <ScmView />}
              {sidebarView === "outline" && <Outline />}
            </aside>
            <Splitter
              side="left"
              size={sidebarWidth}
              min={SIDEBAR_MIN}
              max={SIDEBAR_MAX}
              defaultSize={SIDEBAR_DEFAULT}
              onResize={(w) => useLayout.setState({ sidebarWidth: w })}
            />
          </>
        )}
        <div className="workbench__center">
          <main className="workbench__editor" hidden={showPanel && panelMaximized}>
            <EditorArea />
          </main>
          {showPanel && (
            <>
              {!panelMaximized && (
                <Splitter
                  side="bottom"
                  size={panelHeight}
                  min={PANEL_MIN}
                  max={Math.max(PANEL_MIN, window.innerHeight - 160)}
                  defaultSize={PANEL_DEFAULT}
                  onResize={(h) => useLayout.setState({ panelHeight: h })}
                />
              )}
              <div className="workbench__panel" style={panelMaximized ? { flex: 1 } : { height: panelHeight }}>
                <Panel />
              </div>
            </>
          )}
        </div>
      </div>
      {!zen && <StatusBar />}
      <Overlays />
    </div>
  );
}
