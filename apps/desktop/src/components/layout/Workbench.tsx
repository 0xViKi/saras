import { Splitter } from "@saras/ui";
import { EditorArea } from "../editor/EditorArea";
import { Explorer } from "../explorer/Explorer";
import { Outline } from "../outline/Outline";
import { SearchView } from "../search/SearchView";
import { Overlays } from "../overlays/Overlays";
import { SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN, useLayout } from "../../state/layout";
import { ActivityBar } from "./ActivityBar";
import { StatusBar } from "./StatusBar";

export function Workbench() {
  const { sidebarVisible, sidebarWidth, sidebarView, zen } = useLayout();
  const showSidebar = sidebarVisible && !zen;
  return (
    <div className={`workbench ${zen ? "is-zen" : ""}`}>
      <div className="workbench__main">
        {!zen && <ActivityBar />}
        {showSidebar && (
          <>
            <aside className="sidebar" style={{ width: sidebarWidth }}>
              {sidebarView === "explorer" && <Explorer />}
              {sidebarView === "search" && <SearchView />}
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
        <main className="workbench__editor">
          <EditorArea />
        </main>
      </div>
      {!zen && <StatusBar />}
      <Overlays />
    </div>
  );
}
