import { Bot, Files, GitBranch, ListTree, Search, Settings } from "lucide-react";
import { useSetting } from "../../settings/store";
import { groupChanges, useGit } from "../../state/git";
import { IconButton } from "@saras/ui";
import { shortcutFor } from "../../commands/keyboard";
import { runCommand } from "../../commands/registry";
import { useLayout } from "../../state/layout";

const VIEWS = [
  { view: "explorer", label: "Explorer", command: "workbench.showExplorer", Icon: Files },
  { view: "search", label: "Search", command: "workbench.showSearch", Icon: Search },
  { view: "scm", label: "Source Control", command: "workbench.showScm", Icon: GitBranch },
  { view: "outline", label: "Outline", command: "workbench.showOutline", Icon: ListTree },
] as const;

function ScmBadge() {
  const count = useGit((s) => {
    const g = groupChanges(s.status);
    return g.conflicts.length + g.staged.length + g.changes.length + g.untracked.length;
  });
  if (!count) return null;
  return (
    <span className="activity-bar__badge" aria-label={`${count} changes`}>
      {count > 999 ? "999+" : count}
    </span>
  );
}

export function ActivityBar() {
  const visible = useLayout((s) => s.sidebarVisible);
  const view = useLayout((s) => s.sidebarView);
  const aiVisible = useLayout((s) => s.aiVisible);
  const aiEnabled = useSetting("ai.enabled");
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
      {VIEWS.map(({ view: v, label, command, Icon }) => (
        <IconButton
          key={v}
          size="lg"
          label={withKey(label, command)}
          active={visible && view === v}
          className="activity-bar__item"
          onClick={() => (visible && view === v ? runCommand("workbench.toggleSidebar") : runCommand(command))}
        >
          <Icon size={20} strokeWidth={1.6} />
          {v === "scm" && <ScmBadge />}
        </IconButton>
      ))}
      <div className="activity-bar__spacer" />
      {aiEnabled && (
        <IconButton size="lg" label={withKey("AI Assistant", "ai.toggle")} active={aiVisible} className="activity-bar__item" onClick={() => runCommand("ai.toggle")} data-ai-toggle>
          <Bot size={20} strokeWidth={1.6} />
        </IconButton>
      )}
      <IconButton size="lg" label={withKey("Settings", "workbench.openSettings")} className="activity-bar__item" onClick={() => runCommand("workbench.openSettings")}>
        <Settings size={20} strokeWidth={1.6} />
      </IconButton>
    </nav>
  );
}
