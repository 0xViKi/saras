import { FileX2 } from "lucide-react";
import { Button, EmptyState } from "@saras/ui";
import { closeDoc, docTitle, reloadDoc, type DocMeta } from "../../documents";

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(1)} ${units[i]}`;
}

/** Shown in place of the editor when a document could not be opened. */
export function DocError({ doc }: { doc: DocMeta }) {
  const kind = doc.error?.kind;
  let title = `Could not open ${docTitle(doc)}`;
  let body = doc.error?.message ?? "Unknown error.";
  if (kind === "tooLarge") {
    const m = /is (\d+) bytes, above the (\d+)-byte/.exec(body);
    title = "File too large for the standard editor";
    body = m
      ? `${docTitle(doc)} is ${formatBytes(Number(m[1]))}; the standard editor opens files up to ${formatBytes(Number(m[2]))}. A streaming large-file mode is planned but not available yet.`
      : body;
  } else if (kind === "binary") {
    title = "Binary file";
    body = `${docTitle(doc)} appears to contain binary data, so it is not opened as text. A hex viewer is planned but not available yet.`;
  }
  return (
    <div className="doc-error">
      <EmptyState icon={<FileX2 size={30} strokeWidth={1.4} />} title={title}>
        {body}
      </EmptyState>
      <div className="doc-error__actions">
        {kind !== "tooLarge" && kind !== "binary" && (
          <Button onClick={() => void reloadDoc(doc.id)} variant="primary">
            Try Again
          </Button>
        )}
        <Button onClick={() => void closeDoc(doc.id)}>Close Tab</Button>
      </div>
    </div>
  );
}
