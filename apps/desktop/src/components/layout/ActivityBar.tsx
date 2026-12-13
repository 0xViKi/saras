import { Files, Settings } from "lucide-react";
import { IconButton } from "@saras/ui";
import { shortcutFor } from "../../commands/keyboard";
import { runCommand } from "../../commands/registry";
import { useLayout } from "../../state/layout";

export function ActivityBar() {
  const visible = useLayout((s) => s.sidebarVisible);
  const view = useLayout((s) => s.sidebarView);
  const withKey = (label: string, cmd: string) => {
    const key = shortcutFor(cmd);
    return key ? `${label} (${key})` : label;
  };
  return (
    <nav className="activity-bar" aria-label="Views">
      <div className="activity-bar__brand" aria-hidden>
        <svg viewBox="250 190 540 640" width="20" height="24">
          <defs>
            <linearGradient id="ab-g" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="var(--ui-accent)" />
              <stop offset="1" stopColor="var(--ui-accent-alt)" />
            </linearGradient>
          </defs>
          <path
            d="M664 340c-30-46-86-76-160-76-100 0-168 52-168 128 0 70 52 104 150 126l52 12c60 14 86 32 86 66 0 42-44 72-116 72-70 0-122-28-148-80"
            fill="none"
            stroke="url(#ab-g)"
            strokeWidth="96"
            strokeLinecap="round"
          />
          <circle cx="700" cy="740" r="52" fill="var(--ui-accent)" />
        </svg>
      </div>
      <IconButton
        size="lg"
        label={withKey("Explorer", "workbench.showExplorer")}
        active={visible && view === "explorer"}
        className="activity-bar__item"
        onClick={() => (visible && view === "explorer" ? runCommand("workbench.toggleSidebar") : runCommand("workbench.showExplorer"))}
      >
        <Files size={20} strokeWidth={1.6} />
      </IconButton>
      <div className="activity-bar__spacer" />
      <IconButton size="lg" label={withKey("Settings", "workbench.openSettings")} className="activity-bar__item" onClick={() => runCommand("workbench.openSettings")}>
        <Settings size={20} strokeWidth={1.6} />
      </IconButton>
    </nav>
  );
}
