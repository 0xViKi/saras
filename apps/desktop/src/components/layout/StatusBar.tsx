import { ENCODING_LABELS, LINE_ENDING_LABELS } from "@saras/shared-types";
import { AlertTriangle, FolderClosed, Keyboard } from "lucide-react";
import { setLineEnding, useDocs } from "../../documents";
import { runCommand } from "../../commands/registry";
import { useEditorStatus } from "../../state/editorStatus";
import { useVimMode } from "../../state/keyProfile";
import { openOverlay, useUi } from "../../state/ui";
import { useWorkspace } from "../../state/workspace";
import { useSetting } from "../../settings/store";

function Item({ children, onClick, title }: { children: React.ReactNode; onClick?: () => void; title?: string }) {
  if (!onClick) return <span className="status-bar__item" title={title}>{children}</span>;
  return (
    <button type="button" className="status-bar__item is-button" onClick={onClick} title={title}>
      {children}
    </button>
  );
}

export function StatusBar() {
  const root = useWorkspace((s) => s.name);
  const doc = useDocs((s) => (s.activeId ? s.docs[s.activeId] : undefined));
  const dirtyCount = useDocs((s) => Object.values(s.docs).filter((d) => d.dirty).length);
  const chord = useUi((s) => s.chord);
  const vimMode = useVimMode((s) => s.mode);
  const cursor = useEditorStatus();
  const tabSize = useSetting("editor.tabSize");
  const spaces = useSetting("editor.insertSpaces");
  const ready = doc?.status === "ready";

  return (
    <footer className="status-bar">
      <div className="status-bar__group">
        {root && (
          <Item title="Open folder">
            <FolderClosed size={13} /> {root}
          </Item>
        )}
        {dirtyCount > 0 && <Item title="Documents with unsaved changes">{dirtyCount} unsaved</Item>}
        {vimMode && doc && (
          <span className={`status-bar__item status-bar__vim is-${vimMode.split(" ")[0]!.toLowerCase()}`} title="Vim mode" data-vim-mode={vimMode}>
            -- {vimMode} --
          </span>
        )}
        {chord && (
          <Item title="Waiting for the second key of a chord">
            <Keyboard size={13} /> {chord} …
          </Item>
        )}
      </div>
      {doc && ready && (
        <div className="status-bar__group">
          <Item onClick={() => void runCommand("editor.goToLine")} title="Go to line">
            Ln {cursor.line}, Col {cursor.column}
            {cursor.selected > 0 && ` (${cursor.selected} selected)`}
            {cursor.cursors > 1 && ` · ${cursor.cursors} cursors`}
          </Item>
          <Item title="Indentation (change in Settings)">{spaces ? `Spaces: ${tabSize}` : `Tab Size: ${tabSize}`}</Item>
          <Item onClick={() => openOverlay("encoding")} title="Reopen or save with a different encoding">
            {ENCODING_LABELS[doc.encoding]}
            {doc.hasBom && doc.encoding === "utf8" ? " with BOM" : ""}
          </Item>
          <Item
            onClick={() => setLineEnding(doc.id, doc.lineEnding === "crlf" ? "lf" : "crlf")}
            title={doc.mixedLineEndings ? "Mixed line endings: saving converts them all to this one" : "Click to switch between LF and CRLF"}
          >
            {doc.mixedLineEndings && <AlertTriangle size={12} color="var(--ui-warning)" />}
            {LINE_ENDING_LABELS[doc.lineEnding]}
          </Item>
          <Item onClick={() => openOverlay("language")} title="Select language mode">
            {doc.languageId}
          </Item>
        </div>
      )}
    </footer>
  );
}
