import type { Command } from "../commands/registry";
import { getDoc, useDocs } from "../documents";
import { useWorkspace } from "../state/workspace";
import { cancelAll } from "./client";
import { cancelFolderFormat, formatDoc, formatFolder, minifyDoc } from "./service";

const active = () => {
  const id = useDocs.getState().activeId;
  const d = id ? getDoc(id) : undefined;
  return d?.status === "ready" ? d.id : null;
};

export function formatCommands(): Command[] {
  const hasDoc = () => active() !== null;
  const run = (f: (id: string) => Promise<unknown>) => () => {
    const id = active();
    if (id) void f(id);
  };
  return [
    { id: "editor.formatDocument", title: "Format Document", category: "Edit", enabled: hasDoc, run: run((id) => formatDoc(id)) },
    { id: "editor.formatSelection", title: "Format Selection", category: "Edit", enabled: hasDoc, run: run((id) => formatDoc(id, { selection: true })) },
    { id: "editor.formatDocumentPreview", title: "Format Document with Preview…", category: "Edit", enabled: hasDoc, run: run((id) => formatDoc(id, { preview: true })) },
    { id: "editor.minify", title: "Minify Document", category: "Edit", enabled: hasDoc, run: run((id) => minifyDoc(id)) },
    { id: "editor.formatFolder", title: "Format All Files in Folder…", category: "Edit", enabled: () => useWorkspace.getState().root !== null, run: formatFolder },
    {
      id: "editor.cancelFormat",
      title: "Cancel Formatting",
      category: "Edit",
      run: () => {
        cancelFolderFormat();
        cancelAll();
      },
    },
  ];
}
