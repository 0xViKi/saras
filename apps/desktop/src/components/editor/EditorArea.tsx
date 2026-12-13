import { Loader2 } from "lucide-react";
import { useDocs } from "../../documents";
import { registry } from "../../state/docRegistry";
import { Welcome } from "../welcome/Welcome";
import { DocBanners } from "./DocBanners";
import { DocError } from "./DocError";
import { EditorHost } from "./EditorHost";
import { TabBar } from "./TabBar";

export function EditorArea() {
  const hasDocs = useDocs((s) => s.order.length > 0);
  const doc = useDocs((s) => (s.activeId ? s.docs[s.activeId] : undefined));
  if (!hasDocs) return <Welcome />;
  const ready = doc?.status === "ready" && registry.has(doc.id);
  return (
    <div className="editor-area">
      <TabBar />
      {doc && ready && <DocBanners doc={doc} />}
      <div className="editor-area__body">
        <EditorHost docId={ready ? doc.id : null} visible={ready} />
        {doc?.status === "loading" && (
          <div className="editor-area__loading">
            <Loader2 size={18} className="spin" /> Opening…
          </div>
        )}
        {doc?.status === "error" && <DocError doc={doc} />}
      </div>
    </div>
  );
}
