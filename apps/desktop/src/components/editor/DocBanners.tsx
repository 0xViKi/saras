import { AlertTriangle, FileWarning, Lock } from "lucide-react";
import { Banner, Button } from "@saras/ui";
import { allowEditing, closeDoc, reloadDoc, updateDoc, type DocMeta } from "../../documents";
import { ipc } from "../../ipc/client";
import { ENCODING_LABELS } from "@saras/shared-types";
import { openOverlay, reportError } from "../../state/ui";

async function keepMine(doc: DocMeta) {
  if (!doc.path) return;
  try {
    // Accept the current disk version as the base, so the next save
    // overwrites it deliberately.
    const stamp = await ipc.statFile(doc.path);
    updateDoc(doc.id, { stamp, conflict: null });
  } catch (err) {
    reportError("Could not read file status", err);
  }
}

export function DocBanners({ doc }: { doc: DocMeta }) {
  return (
    <>
      {doc.conflict === "modified" && (
        <Banner
          tone="warning"
          icon={<AlertTriangle size={15} />}
          actions={
            <>
              <Button size="sm" variant="danger" onClick={() => void reloadDoc(doc.id)}>
                Reload from Disk
              </Button>
              <Button size="sm" onClick={() => void keepMine(doc)}>
                Keep My Version
              </Button>
            </>
          }
        >
          This file was changed by another program. Reloading discards your unsaved changes; keeping yours overwrites the other version when you save.
        </Banner>
      )}
      {doc.conflict === "deleted" && (
        <Banner
          tone="warning"
          icon={<FileWarning size={15} />}
          actions={
            <Button size="sm" variant="ghost" onClick={() => void closeDoc(doc.id)}>
              Close
            </Button>
          }
        >
          This file was deleted or moved on disk. Your text is kept; saving recreates the file.
        </Banner>
      )}
      {doc.lossy && !doc.allowEdit && (
        <Banner
          tone="danger"
          icon={<FileWarning size={15} />}
          actions={
            <>
              <Button size="sm" onClick={() => openOverlay("encoding")}>
                Reopen with Encoding…
              </Button>
              <Button size="sm" variant="ghost" onClick={() => allowEditing(doc.id)}>
                Edit Anyway
              </Button>
            </>
          }
        >
          Some bytes are not valid {ENCODING_LABELS[doc.encoding]} and are shown as �. The file is read-only so it is not damaged by saving.
        </Banner>
      )}
      {doc.diskReadOnly && !doc.lossy && !doc.allowEdit && (
        <Banner
          tone="info"
          icon={<Lock size={14} />}
          actions={
            <Button size="sm" variant="ghost" onClick={() => allowEditing(doc.id)}>
              Edit Anyway
            </Button>
          }
        >
          This file is read-only on disk. You can edit it and use Save As to keep your changes elsewhere.
        </Banner>
      )}
    </>
  );
}
