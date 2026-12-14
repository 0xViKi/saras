import { ENCODING_LABELS, LINE_ENDING_LABELS } from "@saras/shared-types";
import { Button, IconButton } from "@saras/ui";
import { ArrowDown, ArrowUp, CaseSensitive, Hash, Regex, RotateCcw, Search, WholeWord, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { reopenAs, type DocMeta } from "../../documents";
import {
  cancelLargeSave,
  cancelLargeSearch,
  getLine,
  openLarge,
  redoLarge,
  reloadLarge,
  replaceLines,
  runLargeSearch,
  setSearchOptions,
  stepMatch,
  undoLarge,
  useLargeFiles,
  usePageTick,
} from "../../state/largeFile";
import { useSettings } from "../../settings/store";
import { BigScroller, rowHeightFor } from "./BigScroller";
import { formatBytes } from "./format";

/** Characters of a line drawn on screen; longer lines are cut with a note. */
const DRAW_CHARS = 20_000;

export function LargeFileView({ doc }: { doc: DocMeta }) {
  const state = useLargeFiles((s) => s.docs[doc.id]);
  usePageTick((t) => t.tick);
  const fontSize = useSettings((s) => s.settings["editor.fontSize"]);
  const lineHeight = useSettings((s) => s.settings["editor.lineHeight"]);
  const rowHeight = rowHeightFor(fontSize, lineHeight);
  const [top, setTop] = useState(0);
  const [cursor, setCursor] = useState(0);
  const [editing, setEditing] = useState<{ line: number; text: string } | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [gotoOpen, setGotoOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const visibleRef = useRef(30);

  useEffect(() => {
    void openLarge(doc.id);
  }, [doc.id]);

  const total = state?.totalLines ?? 0;

  const reveal = useCallback(
    (line: number, center = false) => {
      const vis = visibleRef.current;
      setTop((t) => {
        if (center) return Math.max(0, line - Math.floor(vis / 2));
        if (line < t) return line;
        if (line >= t + vis - 1) return Math.max(0, line - vis + 2);
        return t;
      });
    },
    [],
  );

  const moveCursor = (line: number, center = false) => {
    const l = Math.max(0, Math.min(Math.max(0, total - 1), line));
    setCursor(l);
    reveal(l, center);
  };

  const focusRoot = () => requestAnimationFrame(() => rootRef.current?.focus());

  const commitEdit = async () => {
    if (!editing) return;
    const original = getLine(doc.id, editing.line)?.text;
    const e = editing;
    setEditing(null);
    if (original !== e.text) await replaceLines(doc.id, e.line, 1, [e.text]);
    focusRoot();
  };

  const startEdit = (line: number) => {
    const l = getLine(doc.id, line);
    if (!l) return;
    if (l.truncated > 0) return;
    setEditing({ line, text: l.text });
  };

  const onKey = async (e: React.KeyboardEvent) => {
    // Keys typed in the find, go-to and edit boxes are theirs.
    if (editing || e.target !== e.currentTarget) return;
    const mod = e.ctrlKey || e.metaKey;
    const vis = visibleRef.current;
    let handled = true;
    if (mod && !e.shiftKey && e.key.toLowerCase() === "f") setFindOpen(true);
    else if (mod && e.key.toLowerCase() === "g") setGotoOpen(true);
    else if (mod && !e.shiftKey && e.key.toLowerCase() === "z") {
      const at = await undoLarge(doc.id);
      if (at !== null) moveCursor(at);
    } else if (mod && (e.key.toLowerCase() === "y" || (e.shiftKey && e.key.toLowerCase() === "z"))) {
      const at = await redoLarge(doc.id);
      if (at !== null) moveCursor(at);
    } else if (mod && e.key === "Enter") {
      if (await replaceLines(doc.id, cursor + 1, 0, [""])) {
        moveCursor(cursor + 1);
        setEditing({ line: cursor + 1, text: "" });
      }
    } else if (mod && e.shiftKey && e.key.toLowerCase() === "k") {
      if (total > 1 && (await replaceLines(doc.id, cursor, 1, []))) moveCursor(Math.min(cursor, total - 2));
    } else if (e.key === "Enter" || e.key === "F2") startEdit(cursor);
    else if (e.key === "F3") {
      const m = stepMatch(doc.id, e.shiftKey ? -1 : 1, cursor);
      if (m) moveCursor(m.line, true);
    } else if (e.key === "ArrowDown") moveCursor(cursor + 1);
    else if (e.key === "ArrowUp") moveCursor(cursor - 1);
    else if (e.key === "PageDown") moveCursor(cursor + vis - 1);
    else if (e.key === "PageUp") moveCursor(cursor - vis + 1);
    else if (mod && e.key === "Home") moveCursor(0);
    else if (mod && e.key === "End") moveCursor(total - 1);
    else if (e.key === "Escape" && findOpen) {
      setFindOpen(false);
      cancelLargeSearch(doc.id);
    } else handled = false;
    if (handled) e.preventDefault();
  };

  if (!state) return null;
  const search = state.search;
  const current = search.current >= 0 ? search.matches[search.current] : undefined;
  const info = state.info;
  const pct = info && info.size > 0 ? Math.min(100, Math.round((state.indexedBytes / info.size) * 100)) : 0;

  return (
    <div
      ref={rootRef}
      className="large-view big-view"
      tabIndex={0}
      onKeyDown={(e) => void onKey(e)}
      data-large-view={doc.id}
      aria-label={`${doc.path ?? ""} in large-file mode`}
    >
      <div className="large-view__bar">
        <span className="large-view__badge" title="Lines are read from disk as you scroll. Syntax highlighting and language features are off in this mode.">
          Large-file mode
        </span>
        {info && (
          <span className="large-view__meta">
            {formatBytes(info.size)} · {ENCODING_LABELS[info.encoding]}
            {info.hasBom ? " with BOM" : ""} · {LINE_ENDING_LABELS[info.lineEnding]} ·{" "}
            <span data-large-lines>
              {state.indexing ? `indexing ${pct}% (${total.toLocaleString()} lines so far)` : `${total.toLocaleString()} lines`}
            </span>
          </span>
        )}
        <span className="large-view__spacer" />
        {state.saving && (
          <span className="large-view__saving">
            Saving {state.saving.total ? Math.min(100, Math.round((state.saving.written / state.saving.total) * 100)) : 0}%
            <Button size="sm" variant="ghost" onClick={() => cancelLargeSave(doc.id)}>
              Cancel
            </Button>
          </span>
        )}
        <span className="large-view__pos">Ln {(cursor + 1).toLocaleString()}</span>
        <IconButton label="Find (Ctrl+F)" size="sm" onClick={() => setFindOpen(true)}>
          <Search size={14} />
        </IconButton>
        <IconButton label="Go to Line (Ctrl+G)" size="sm" onClick={() => setGotoOpen(true)}>
          <Hash size={14} />
        </IconButton>
        <Button size="sm" variant="ghost" onClick={() => void reopenAs(doc.id, "hex")} disabled={doc.dirty}>
          Hex
        </Button>
        <IconButton label="Reload from Disk" size="sm" onClick={() => void reloadLarge(doc.id)}>
          <RotateCcw size={14} />
        </IconButton>
      </div>
      {state.error && <div className="large-view__error" role="alert">{state.error}</div>}
      {gotoOpen && (
        <GotoBar
          label={`Go to line (1–${total.toLocaleString()})`}
          onGo={(v) => {
            const n = Number(v.replace(/[,_\s]/g, ""));
            if (Number.isFinite(n) && n >= 1) moveCursor(n - 1, true);
            setGotoOpen(false);
            focusRoot();
          }}
          onClose={() => {
            setGotoOpen(false);
            focusRoot();
          }}
        />
      )}
      {findOpen && (
        <div className="large-find" role="search">
          <input
            autoFocus
            className="large-find__input"
            aria-label="Find in large file"
            placeholder="Find (Rust regex syntax in regex mode)"
            value={search.pattern}
            onChange={(e) => setSearchOptions(doc.id, { pattern: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (search.summary && !search.running && search.matches.length) {
                  const m = stepMatch(doc.id, e.shiftKey ? -1 : 1, cursor);
                  if (m) moveCursor(m.line, true);
                } else void runLargeSearch(doc.id).then(() => {
                  const m = stepMatch(doc.id, 1, cursor);
                  if (m) moveCursor(m.line, true);
                });
              } else if (e.key === "Escape") {
                e.preventDefault();
                cancelLargeSearch(doc.id);
                setFindOpen(false);
                focusRoot();
              }
            }}
          />
          <Toggle label="Match Case" on={search.caseSensitive} onClick={() => setSearchOptions(doc.id, { caseSensitive: !search.caseSensitive, ...reset })}>
            <CaseSensitive size={14} />
          </Toggle>
          <Toggle label="Match Whole Word" on={search.wholeWord} onClick={() => setSearchOptions(doc.id, { wholeWord: !search.wholeWord, ...reset })}>
            <WholeWord size={14} />
          </Toggle>
          <Toggle label="Use Regular Expression" on={search.isRegex} onClick={() => setSearchOptions(doc.id, { isRegex: !search.isRegex, ...reset })}>
            <Regex size={14} />
          </Toggle>
          <span className="large-find__count" data-large-find-count>
            {search.error
              ? search.error
              : search.running
                ? `Searching… ${search.matches.length.toLocaleString()} found, ${search.linesSearched.toLocaleString()} lines`
                : search.summary
                  ? `${search.current >= 0 ? `${(search.current + 1).toLocaleString()} of ` : ""}${search.summary.matches.toLocaleString()}${search.summary.limitHit ? "+" : ""} matches`
                  : "Press Enter to search"}
          </span>
          <IconButton label="Previous Match (Shift+F3)" size="sm" onClick={() => { const m = stepMatch(doc.id, -1, cursor); if (m) moveCursor(m.line, true); }}>
            <ArrowUp size={14} />
          </IconButton>
          <IconButton label="Next Match (F3)" size="sm" onClick={() => { const m = stepMatch(doc.id, 1, cursor); if (m) moveCursor(m.line, true); }}>
            <ArrowDown size={14} />
          </IconButton>
          <IconButton label="Close Find" size="sm" onClick={() => { cancelLargeSearch(doc.id); setFindOpen(false); focusRoot(); }}>
            <X size={14} />
          </IconButton>
        </div>
      )}
      <BigScroller count={total} rowHeight={rowHeight} top={top} onTop={setTop} label="Lines">
        {(first, visible) => {
          visibleRef.current = visible;
          const rows = [];
          const gutter = String(total).length;
          for (let i = first; i < Math.min(total, first + visible); i++) {
            const line = getLine(doc.id, i);
            const isEditing = editing?.line === i;
            const match = current && current.line === i ? current : undefined;
            rows.push(
              <div
                key={i}
                className={`large-row ${i === cursor ? "is-cursor" : ""}`}
                style={{ height: rowHeight, lineHeight: `${rowHeight}px` }}
                data-line={i + 1}
                onMouseDown={() => setCursor(i)}
                onDoubleClick={() => startEdit(i)}
              >
                <span className="large-row__no" style={{ width: `${gutter + 1}ch` }}>
                  {i + 1}
                </span>
                {isEditing ? (
                  <input
                    autoFocus
                    className="large-row__edit"
                    aria-label={`Edit line ${i + 1}`}
                    value={editing.text}
                    onChange={(e) => setEditing({ line: i, text: e.target.value })}
                    onBlur={() => void commitEdit()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void commitEdit();
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        setEditing(null);
                        focusRoot();
                      }
                      e.stopPropagation();
                    }}
                  />
                ) : (
                  <span className="large-row__text">{line ? renderText(line.text, line.truncated, match) : <span className="large-row__loading">…</span>}</span>
                )}
              </div>,
            );
          }
          return <div className="large-rows">{rows}</div>;
        }}
      </BigScroller>
    </div>
  );
}

const reset = { matches: [], summary: null, current: -1 };

function renderText(text: string, truncated: number, match?: { col: number; endCol: number }) {
  const shown = text.length > DRAW_CHARS ? text.slice(0, DRAW_CHARS) : text;
  const hidden = text.length - shown.length;
  const note =
    truncated > 0 || hidden > 0 ? (
      <span className="large-row__more" title="Long lines are shown in part and cannot be edited in large-file mode">
        … {hidden > 0 ? `${hidden.toLocaleString()} more characters` : ""}
        {truncated > 0 ? `${hidden > 0 ? ", " : ""}${formatBytes(truncated)} more` : ""}
      </span>
    ) : null;
  if (!match || match.col >= shown.length) {
    return (
      <>
        {shown}
        {note}
      </>
    );
  }
  return (
    <>
      {shown.slice(0, match.col)}
      <mark className="large-row__match">{shown.slice(match.col, match.endCol)}</mark>
      {shown.slice(match.endCol)}
      {note}
    </>
  );
}

function Toggle({ label, on, onClick, children }: { label: string; on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <IconButton label={label} size="sm" active={on} aria-pressed={on} onClick={onClick}>
      {children}
    </IconButton>
  );
}

export function GotoBar({ label, onGo, onClose }: { label: string; onGo: (value: string) => void; onClose: () => void }) {
  const [value, setValue] = useState("");
  return (
    <div className="large-find">
      <input
        autoFocus
        className="large-find__input"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={onClose}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onGo(value);
          } else if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          }
        }}
      />
    </div>
  );
}

/** Keys the large-file and hex views handle themselves, which the global
 *  shortcut handler must leave alone while they have focus. */
export function viewerOwnsKey(e: KeyboardEvent): boolean {
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  if (mod && ["f", "g", "z", "y", "enter"].includes(k)) return true;
  if (mod && e.shiftKey && k === "k") return true;
  return !mod && !e.altKey && ["enter", "f2", "f3", "escape"].includes(k);
}

