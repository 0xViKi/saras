import { createDiffView, languageById, loadLanguage, type DiffLayout, type DiffViewHandle } from "@saras/editor";
import { IconButton } from "@saras/ui";
import { ArrowDown, ArrowUp, Columns2, FileText, FoldVertical, RotateCcw, Rows2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { findDocByPath, openFile, useDocs, type DiffSide, type DocMeta } from "../../documents";
import { ipc } from "../../ipc/client";
import { AppError } from "../../ipc/errors";
import { registry } from "../../state/docRegistry";
import { useGit } from "../../state/git";
import { getSetting } from "../../settings/store";
import { formatBytes } from "./format";

type Loaded = { text: string } | { note: string };

/** Layout and collapsing are remembered for the session. */
let lastLayout: DiffLayout = "split";
let lastCollapse = true;

async function loadSide(side: DiffSide): Promise<Loaded> {
  if (side.kind === "empty") return { text: "" };
  if (side.kind === "file" || side.kind === "disk") {
    const open = side.kind === "file" ? findDocByPath(side.path) : undefined;
    if (open && open.status === "ready" && registry.has(open.id)) return { text: registry.text(open.id) ?? "" };
    try {
      const doc = await ipc.readTextFile(side.path, undefined, getSetting("files.editorSizeLimit") * 1024 * 1024);
      return { text: doc.content };
    } catch (err) {
      const e = AppError.from(err);
      if (e.kind === "notFound") return { text: "" };
      if (e.kind === "binary") return { note: "Binary file: not shown" };
      if (e.kind === "tooLarge") return { note: "Too large to compare" };
      throw e;
    }
  }
  const c = await ipc.gitFile(side.root, side.rev, side.path);
  if (c.missing) return { text: "" };
  if (c.binary) return { note: `Binary file (${formatBytes(c.size)}): not shown` };
  if (c.tooLarge) return { note: `Too large to compare (${formatBytes(c.size)})` };
  return { text: c.text ?? "" };
}

export function DiffView({ doc }: { doc: DocMeta }) {
  const spec = doc.diff!;
  const host = useRef<HTMLDivElement>(null);
  const handle = useRef<DiffViewHandle | null>(null);
  const [layout, setLayout] = useState<DiffLayout>(lastLayout);
  const [collapse, setCollapse] = useState(lastCollapse);
  const [texts, setTexts] = useState<[Loaded, Loaded] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [identical, setIdentical] = useState(false);
  const gitVersion = useGit((s) => s.version);
  // A file side follows its open buffer: reload when it is saved or edited.
  const fileDirty = useDocs((s) => (spec.right.kind === "file" ? findDocByPath(spec.right.path)?.dirty : undefined) ?? null);

  const reload = useCallback(async () => {
    try {
      const [a, b] = await Promise.all([loadSide(spec.left), loadSide(spec.right)]);
      setTexts([a, b]);
      setError(null);
    } catch (err) {
      setError(AppError.from(err).message);
    }
  }, [spec]);

  useEffect(() => {
    void reload();
  }, [reload, gitVersion, fileDirty]);

  useEffect(() => {
    const el = host.current;
    if (!el || !texts) return;
    const [a, b] = texts;
    if (!("text" in a) || !("text" in b)) return;
    setIdentical(a.text === b.text);
    let cancelled = false;
    let view: DiffViewHandle | null = null;
    void loadLanguage(languageById(spec.languageId)).then((language) => {
      if (cancelled) return;
      view = createDiffView({
        parent: el,
        original: a.text,
        modified: b.text,
        language,
        layout,
        collapse,
        wrap: getSetting("editor.wordWrap"),
      });
      handle.current = view;
    });
    return () => {
      cancelled = true;
      view?.destroy();
      handle.current = null;
      el.replaceChildren();
    };
  }, [texts, layout, collapse, spec.languageId]);

  const note = texts && (("note" in texts[0] && texts[0].note) || ("note" in texts[1] && texts[1].note));

  return (
    <div className="diff-view big-view" data-diff-view={doc.id} aria-label={`Comparison: ${spec.title}`}>
      <div className="large-view__bar">
        <span className="large-view__badge">Diff</span>
        <span className="large-view__meta diff-view__sides" title={`${spec.left.label} ↔ ${spec.right.label}`}>
          <span className="diff-view__side diff-view__side--left">{spec.left.label}</span>
          <span aria-hidden>↔</span>
          <span className="diff-view__side diff-view__side--right">{spec.right.label}</span>
        </span>
        {identical && <span className="diff-view__identical">No differences</span>}
        <span className="large-view__spacer" />
        <IconButton label="Previous change" onClick={() => handle.current?.previous()}>
          <ArrowUp size={15} />
        </IconButton>
        <IconButton label="Next change" onClick={() => handle.current?.next()}>
          <ArrowDown size={15} />
        </IconButton>
        <IconButton
          label={layout === "split" ? "Show inline" : "Show side by side"}
          onClick={() => {
            lastLayout = layout === "split" ? "inline" : "split";
            setLayout(lastLayout);
          }}
        >
          {layout === "split" ? <Rows2 size={15} /> : <Columns2 size={15} />}
        </IconButton>
        <IconButton
          label={collapse ? "Show unchanged lines" : "Collapse unchanged lines"}
          active={collapse}
          onClick={() => {
            lastCollapse = !collapse;
            setCollapse(lastCollapse);
          }}
        >
          <FoldVertical size={15} />
        </IconButton>
        <IconButton label="Refresh" onClick={() => void reload()}>
          <RotateCcw size={15} />
        </IconButton>
        {spec.right.kind === "file" && (
          <IconButton label="Open file" onClick={() => void openFile((spec.right as { path: string }).path)}>
            <FileText size={15} />
          </IconButton>
        )}
      </div>
      {error && (
        <div className="large-view__error" role="alert">
          {error}
        </div>
      )}
      {note ? <div className="diff-view__note">{note}</div> : <div ref={host} className="diff-view__body" />}
    </div>
  );
}
