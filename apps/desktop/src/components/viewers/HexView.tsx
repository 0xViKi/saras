import { ENCODING_LABELS, type FileInspection } from "@saras/shared-types";
import { Button, IconButton } from "@saras/ui";
import { Hash, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { reopenAs, type DocMeta } from "../../documents";
import { ipc } from "../../ipc/client";
import { AppError } from "../../ipc/errors";
import { useSettings } from "../../settings/store";
import { BigScroller, rowHeightFor } from "./BigScroller";
import { formatBytes } from "./format";
import { GotoBar } from "./LargeFileView";

const COLS = 16;
const BLOCK = 64 * 1024;
const MAX_BLOCKS = 32;

/** Byte blocks read on demand, per file. */
class ByteCache {
  private blocks = new Map<number, Uint8Array>();
  private pending = new Set<number>();
  constructor(
    private path: string,
    private onLoad: () => void,
    private onError: (message: string) => void,
  ) {}

  byte(offset: number): number | undefined {
    const b = Math.floor(offset / BLOCK);
    const block = this.blocks.get(b);
    if (block) return block[offset - b * BLOCK];
    if (!this.pending.has(b)) {
      this.pending.add(b);
      ipc
        .readBytes(this.path, b * BLOCK, BLOCK)
        .then((buf) => {
          this.blocks.set(b, new Uint8Array(buf));
          if (this.blocks.size > MAX_BLOCKS) this.blocks.delete(this.blocks.keys().next().value!);
          this.onLoad();
        })
        .catch((err) => this.onError(AppError.from(err).message))
        .finally(() => this.pending.delete(b));
    }
    return undefined;
  }

  /** Up to `n` bytes at `offset` that are loaded (for the inspector). */
  slice(offset: number, n: number): number[] {
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      const v = this.byte(offset + i);
      if (v === undefined) break;
      out.push(v);
    }
    return out;
  }
}

const hex2 = (n: number) => n.toString(16).padStart(2, "0");
const printable = (n: number) => (n >= 0x20 && n < 0x7f ? String.fromCharCode(n) : "·");

export function HexView({ doc }: { doc: DocMeta }) {
  const [size, setSize] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, setTick] = useState(0);
  const [top, setTop] = useState(0);
  const [cursor, setCursor] = useState(0);
  const [gotoOpen, setGotoOpen] = useState(false);
  const [inspection, setInspection] = useState<FileInspection | "loading" | null>(null);
  const cache = useRef<ByteCache | null>(null);
  const visibleRef = useRef(30);
  const rootRef = useRef<HTMLDivElement>(null);
  const fontSize = useSettings((s) => s.settings["editor.fontSize"]);
  const lineHeight = useSettings((s) => s.settings["editor.lineHeight"]);
  const rowHeight = rowHeightFor(fontSize, lineHeight);

  const load = useCallback(() => {
    if (!doc.path) return;
    cache.current = new ByteCache(doc.path, () => setTick((t) => t + 1), setError);
    setError(null);
    ipc
      .statFile(doc.path)
      .then((s) => (s ? setSize(s.size) : setError("The file no longer exists.")))
      .catch((err) => setError(AppError.from(err).message));
  }, [doc.path]);
  useEffect(load, [load]);

  if (!doc.path) return null;
  const rows = size === null ? 0 : Math.ceil(size / COLS);
  const last = Math.max(0, (size ?? 1) - 1);

  const move = (offset: number, center = false) => {
    const o = Math.max(0, Math.min(last, offset));
    setCursor(o);
    const row = Math.floor(o / COLS);
    const vis = visibleRef.current;
    setTop((t) => (center ? Math.max(0, row - Math.floor(vis / 2)) : row < t ? row : row >= t + vis - 1 ? row - vis + 2 : t));
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    const mod = e.ctrlKey || e.metaKey;
    const vis = visibleRef.current;
    let handled = true;
    if (mod && e.key.toLowerCase() === "g") setGotoOpen(true);
    else if (e.key === "ArrowRight") move(cursor + 1);
    else if (e.key === "ArrowLeft") move(cursor - 1);
    else if (e.key === "ArrowDown") move(cursor + COLS);
    else if (e.key === "ArrowUp") move(cursor - COLS);
    else if (e.key === "PageDown") move(cursor + COLS * (vis - 1));
    else if (e.key === "PageUp") move(cursor - COLS * (vis - 1));
    else if (mod && e.key === "Home") move(0);
    else if (mod && e.key === "End") move(last);
    else if (e.key === "Home") move(cursor - (cursor % COLS));
    else if (e.key === "End") move(cursor - (cursor % COLS) + COLS - 1);
    else handled = false;
    if (handled) e.preventDefault();
  };

  const bytes = cache.current?.slice(cursor, 8) ?? [];
  const offsetDigits = Math.max(8, (size ?? 0).toString(16).length);

  return (
    <div ref={rootRef} className="hex-view big-view" tabIndex={0} onKeyDown={onKey} data-hex-view={doc.id} aria-label={`${doc.path} in hex viewer`}>
      <div className="large-view__bar">
        <span className="large-view__badge">Hex viewer</span>
        <span className="large-view__meta">{size !== null ? `${formatBytes(size)} (${size.toLocaleString()} bytes) · read-only` : "…"}</span>
        <span className="large-view__spacer" />
        <span className="large-view__pos" data-hex-offset>
          Offset 0x{cursor.toString(16).toUpperCase()} ({cursor.toLocaleString()})
        </span>
        <IconButton label="Go to Offset (Ctrl+G)" size="sm" onClick={() => setGotoOpen(true)}>
          <Hash size={14} />
        </IconButton>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setInspection("loading");
            ipc.inspectFile(doc.path!).then(setInspection, (err) => {
              setInspection(null);
              setError(AppError.from(err).message);
            });
          }}
        >
          Inspect Encoding
        </Button>
        <Button size="sm" variant="ghost" onClick={() => void reopenAs(doc.id, null)}>
          Open as Text
        </Button>
        <IconButton label="Reload from Disk" size="sm" onClick={load}>
          <RotateCcw size={14} />
        </IconButton>
      </div>
      {error && <div className="large-view__error" role="alert">{error}</div>}
      {gotoOpen && (
        <GotoBar
          label="Go to offset (decimal, or hex with 0x)"
          onGo={(v) => {
            const t = v.trim().toLowerCase().replace(/[_\s]/g, "");
            const n = t.startsWith("0x") ? parseInt(t.slice(2), 16) : Number(t);
            if (Number.isFinite(n)) move(n, true);
            setGotoOpen(false);
            requestAnimationFrame(() => rootRef.current?.focus());
          }}
          onClose={() => {
            setGotoOpen(false);
            requestAnimationFrame(() => rootRef.current?.focus());
          }}
        />
      )}
      <div className="hex-view__body">
        <BigScroller count={rows} rowHeight={rowHeight} top={top} onTop={setTop} label="Rows">
          {(first, visible) => {
            visibleRef.current = visible;
            const out = [];
            for (let r = first; r < Math.min(rows, first + visible); r++) {
              const base = r * COLS;
              const hexCells = [];
              const ascii = [];
              for (let c = 0; c < COLS; c++) {
                const off = base + c;
                if (size !== null && off >= size) break;
                const v = cache.current?.byte(off);
                const cls = off === cursor ? "is-cursor" : "";
                hexCells.push(
                  <span key={c} className={`hex-cell ${cls} ${c === 8 ? "is-gap" : ""}`} onMouseDown={() => setCursor(off)}>
                    {v === undefined ? "··" : hex2(v)}
                  </span>,
                );
                ascii.push(
                  <span key={c} className={`hex-char ${cls}`} onMouseDown={() => setCursor(off)}>
                    {v === undefined ? " " : printable(v)}
                  </span>,
                );
              }
              out.push(
                <div key={r} className="hex-row" style={{ height: rowHeight, lineHeight: `${rowHeight}px` }}>
                  <span className="hex-row__offset">{base.toString(16).toUpperCase().padStart(offsetDigits, "0")}</span>
                  <span className="hex-row__bytes">{hexCells}</span>
                  <span className="hex-row__ascii">{ascii}</span>
                </div>,
              );
            }
            return <div className="hex-rows">{out}</div>;
          }}
        </BigScroller>
        <aside className="hex-inspector" aria-label="Data inspector">
          <h3>At offset {cursor.toLocaleString()}</h3>
          <DataInspector bytes={bytes} />
          {inspection && (
            <>
              <h3>File</h3>
              {inspection === "loading" ? <p>Reading the whole file…</p> : <InspectionTable r={inspection} />}
            </>
          )}
        </aside>
      </div>
    </div>
  );
}

function DataInspector({ bytes }: { bytes: number[] }) {
  if (bytes.length === 0) return <p>…</p>;
  const view = new DataView(new Uint8Array(bytes).buffer);
  const n = bytes.length;
  const rows: [string, string][] = [
    ["Hex", hex2(bytes[0]!).toUpperCase()],
    ["Binary", bytes[0]!.toString(2).padStart(8, "0")],
    ["UInt8", String(view.getUint8(0))],
    ["Int8", String(view.getInt8(0))],
  ];
  if (n >= 2) rows.push(["UInt16 LE", String(view.getUint16(0, true))], ["UInt16 BE", String(view.getUint16(0, false))]);
  if (n >= 4)
    rows.push(
      ["UInt32 LE", String(view.getUint32(0, true))],
      ["Int32 LE", String(view.getInt32(0, true))],
      ["UInt32 BE", String(view.getUint32(0, false))],
      ["Float32 LE", String(view.getFloat32(0, true))],
    );
  if (n >= 8) rows.push(["Int64 LE", String(view.getBigInt64(0, true))], ["Float64 LE", String(view.getFloat64(0, true))]);
  const utf8 = new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(bytes.slice(0, 4)));
  rows.push(["UTF-8", JSON.stringify([...utf8][0] ?? "")]);
  return (
    <table className="hex-inspector__table">
      <tbody>
        {rows.map(([k, v]) => (
          <tr key={k}>
            <th>{k}</th>
            <td>{v}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function InspectionTable({ r }: { r: FileInspection }) {
  const rows: [string, string][] = [
    ["Size", `${formatBytes(r.size)} (${r.size.toLocaleString()} bytes)`],
    ["Detected encoding", ENCODING_LABELS[r.encoding]],
    ["Byte order mark", r.bom ?? "none"],
    ["Valid UTF-8", r.validUtf8 ? "yes" : `no (first invalid byte at ${r.firstInvalidUtf8?.toLocaleString()})`],
    ["Plain ASCII", r.nonAscii ? "no" : "yes"],
    ["Looks binary", r.binary ? "yes" : "no"],
    ["LF line endings", r.lf.toLocaleString()],
    ["CRLF line endings", r.crlf.toLocaleString()],
    ["CR line endings", r.cr.toLocaleString()],
    ["NUL bytes", r.nulBytes.toLocaleString()],
  ];
  return (
    <table className="hex-inspector__table" data-inspection>
      <tbody>
        {rows.map(([k, v]) => (
          <tr key={k}>
            <th>{k}</th>
            <td>{v}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
