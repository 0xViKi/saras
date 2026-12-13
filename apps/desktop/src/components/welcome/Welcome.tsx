import { FilePlus2, FileText, FolderOpen, X } from "lucide-react";
import { Kbd } from "@saras/ui";
import { openFile } from "../../documents";
import { shortcutFor } from "../../commands/keyboard";
import { runCommand } from "../../commands/registry";
import { FileIcon, FolderIcon } from "../../lib/fileIcons";
import { basename, dirname } from "../../lib/paths";
import { forgetRecent, openRecentFolder, useWorkspace } from "../../state/workspace";

function Action({ icon, label, command }: { icon: React.ReactNode; label: string; command: string }) {
  const key = shortcutFor(command);
  return (
    <button className="welcome__action" onClick={() => void runCommand(command)}>
      <span className="welcome__action-icon">{icon}</span>
      <span className="welcome__action-label">{label}</span>
      {key && <Kbd>{key}</Kbd>}
    </button>
  );
}

export function Welcome() {
  const folders = useWorkspace((s) => s.recentFolders);
  const files = useWorkspace((s) => s.recentFiles);
  const root = useWorkspace((s) => s.root);
  const hints: [string, string][] = [
    ["Show all commands", "workbench.commandPalette"],
    ["Go to file", "workbench.quickOpen"],
    ["Toggle sidebar", "workbench.toggleSidebar"],
    ["Settings", "workbench.openSettings"],
  ];
  return (
    <div className="welcome">
      <div className="welcome__inner">
        <div className="welcome__hero">
          <h1 className="welcome__title">Saras</h1>
          <p className="welcome__tagline">A fast, focused workstation for code and text.</p>
        </div>
        <div className="welcome__grid">
          <section>
            <h2 className="welcome__heading">Start</h2>
            <Action icon={<FilePlus2 size={16} />} label="New File" command="file.new" />
            <Action icon={<FileText size={16} />} label="Open File…" command="file.open" />
            <Action icon={<FolderOpen size={16} />} label="Open Folder…" command="file.openFolder" />
            <h2 className="welcome__heading welcome__heading--spaced">Shortcuts</h2>
            <dl className="welcome__hints">
              {hints.map(([label, cmd]) => (
                <div key={cmd} className="welcome__hint">
                  <dt>{label}</dt>
                  <dd>
                    <Kbd>{shortcutFor(cmd) ?? "—"}</Kbd>
                  </dd>
                </div>
              ))}
            </dl>
          </section>
          <section>
            <h2 className="welcome__heading">Recent</h2>
            {folders.length === 0 && files.length === 0 && <p className="welcome__muted">Folders and files you open will appear here.</p>}
            {folders.slice(0, 6).map((r) => (
              <div key={r.path} className="welcome__recent">
                <button className="welcome__recent-main" title={r.path} onClick={() => void openRecentFolder(r.path)}>
                  <FolderIcon open={false} size={14} />
                  <span className="welcome__recent-name">{basename(r.path)}</span>
                  <span className="welcome__recent-path">{dirname(r.path)}</span>
                </button>
                <button className="welcome__recent-remove" aria-label={`Remove ${basename(r.path)} from recent`} onClick={() => void forgetRecent(r.path)}>
                  <X size={12} />
                </button>
              </div>
            ))}
            {files.slice(0, root ? 8 : 6).map((r) => (
              <div key={r.path} className="welcome__recent">
                <button className="welcome__recent-main" title={r.path} onClick={() => void openFile(r.path)}>
                  <FileIcon path={r.path} size={14} />
                  <span className="welcome__recent-name">{basename(r.path)}</span>
                  <span className="welcome__recent-path">{dirname(r.path)}</span>
                </button>
                <button className="welcome__recent-remove" aria-label={`Remove ${basename(r.path)} from recent`} onClick={() => void forgetRecent(r.path)}>
                  <X size={12} />
                </button>
              </div>
            ))}
          </section>
        </div>
      </div>
    </div>
  );
}
