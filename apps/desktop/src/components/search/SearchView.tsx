import { CaseSensitive, ChevronRight, ListCollapse, MoreHorizontal, RefreshCw, Regex, Replace, ReplaceAll, Search, Square, WholeWord, X } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import { EmptyState, IconButton, TextInput, VirtualList } from "@saras/ui";
import type { FileMatches, SearchMatch } from "@saras/shared-types";
import { FileIcon } from "../../lib/fileIcons";
import { basename, dirname } from "../../lib/paths";
import { shortcutFor } from "../../commands/keyboard";
import {
  cancelSearch,
  clearResults,
  collapseAll,
  dismissFile,
  openMatch,
  replaceAll,
  replaceInFile,
  runSearch,
  toggleCollapsed,
  updateForm,
  useSearch,
} from "../../state/search";
import { useWorkspace } from "../../state/workspace";

type Row =
  | { kind: "file"; file: FileMatches }
  | { kind: "match"; file: FileMatches; match: SearchMatch; index: number };

const ROW_HEIGHT = 22;

function Toggle({ on, label, onClick, children }: { on: boolean; label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <IconButton size="sm" label={label} active={on} aria-pressed={on} className="search__toggle" onClick={onClick}>
      {children}
    </IconButton>
  );
}

/** Split a preview around the match, as UTF-16 offsets. */
function Preview({ match, replacing }: { match: SearchMatch; replacing: boolean }) {
  const p = match.preview;
  const before = p.slice(0, match.previewStart);
  const hit = p.slice(match.previewStart, match.previewEnd);
  const after = p.slice(match.previewEnd);
  const multi = match.endLine > match.line;
  return (
    <span className="search__preview">
      {before}
      <mark className={replacing && match.replacement !== null ? "search__hit is-replaced" : "search__hit"}>
        {hit}
        {multi && "⏎"}
      </mark>
      {replacing && match.replacement !== null && <ins className="search__replacement">{match.replacement}</ins>}
      {after}
    </span>
  );
}

export function SearchView() {
  const s = useSearch();
  const root = useWorkspace((w) => w.root);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (s.focusToken === 0) return;
    input.current?.focus();
    input.current?.select();
  }, [s.focusToken]);

  const rows = useMemo<Row[]>(
    () =>
      s.files.flatMap((file): Row[] => [
        { kind: "file", file },
        ...(s.collapsed[file.path] ? [] : file.matches.map((match, index): Row => ({ kind: "match", file, match, index }))),
      ]),
    [s.files, s.collapsed],
  );
  const total = useMemo(() => s.files.reduce((n, f) => n + f.matches.length, 0), [s.files]);
  const replacing = s.showReplace;

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if ((e.ctrlKey || e.metaKey) && e.altKey && replacing) void replaceAll();
      else void runSearch();
    } else if (e.key === "Escape" && s.status === "running") {
      e.preventDefault();
      cancelSearch();
    }
  };

  let summary = "";
  if (s.status === "running") summary = `Searching… ${total} result${total === 1 ? "" : "s"} so far`;
  else if (s.summary) {
    const { summary: sum } = s;
    summary =
      total === 0
        ? `No results in ${sum.filesSearched} file${sum.filesSearched === 1 ? "" : "s"}`
        : `${total} result${total === 1 ? "" : "s"} in ${s.files.length} file${s.files.length === 1 ? "" : "s"}`;
    if (sum.cancelled) summary += " (cancelled)";
    if (sum.truncated) summary += " — stopped at the result limit";
  }
  const skipped = s.summary
    ? [
        s.summary.skippedBinary && `${s.summary.skippedBinary} binary`,
        s.summary.skippedLarge && `${s.summary.skippedLarge} too large`,
        s.summary.skippedUnreadable && `${s.summary.skippedUnreadable} unreadable`,
      ].filter(Boolean)
    : [];

  return (
    <section className="search" data-focus-zone="search" aria-label="Search">
      <header className="sidebar__header">
        <span className="sidebar__title">Search</span>
        <div className="sidebar__actions">
          {s.status === "running" ? (
            <IconButton size="sm" label="Cancel Search" onClick={cancelSearch}>
              <Square size={13} />
            </IconButton>
          ) : (
            <IconButton size="sm" label="Refresh" onClick={() => void runSearch()} disabled={!s.pattern}>
              <RefreshCw size={14} />
            </IconButton>
          )}
          <IconButton size="sm" label="Clear Results" onClick={() => { updateForm({ pattern: "" }); clearResults(); }} disabled={!s.files.length && !s.pattern}>
            <X size={15} />
          </IconButton>
          <IconButton size="sm" label="Collapse All" onClick={collapseAll} disabled={!s.files.length}>
            <ListCollapse size={15} />
          </IconButton>
        </div>
      </header>

      <div className="search__form">
        <button
          type="button"
          className={`search__expand ${replacing ? "is-open" : ""}`}
          aria-label="Toggle Replace"
          aria-expanded={replacing}
          title={`Toggle Replace${shortcutFor("workbench.replaceInFiles") ? ` (${shortcutFor("workbench.replaceInFiles")})` : ""}`}
          onClick={() => updateForm({ showReplace: !replacing })}
        >
          <ChevronRight size={14} />
        </button>
        <div className="search__fields">
          <div className="search__field">
            <TextInput
              ref={input}
              data-search-input=""
              placeholder="Search"
              aria-label="Search"
              value={s.pattern}
              onChange={(e) => updateForm({ pattern: e.target.value })}
              onKeyDown={onKey}
            />
            <div className="search__toggles">
              <Toggle on={s.caseSensitive} label="Match Case" onClick={() => updateForm({ caseSensitive: !s.caseSensitive })}>
                <CaseSensitive size={15} />
              </Toggle>
              <Toggle on={s.wholeWord} label="Match Whole Word" onClick={() => updateForm({ wholeWord: !s.wholeWord })}>
                <WholeWord size={15} />
              </Toggle>
              <Toggle on={s.isRegex} label="Use Regular Expression (Rust regex syntax)" onClick={() => updateForm({ isRegex: !s.isRegex })}>
                <Regex size={15} />
              </Toggle>
            </div>
          </div>
          {replacing && (
            <div className="search__field">
              <TextInput
                placeholder={s.isRegex ? "Replace ($1, ${name} for groups)" : "Replace"}
                aria-label="Replace"
                value={s.replacement}
                onChange={(e) => updateForm({ replacement: e.target.value })}
                onKeyDown={onKey}
              />
              <div className="search__toggles">
                <IconButton size="sm" label="Replace All (Ctrl+Alt+Enter)" onClick={() => void replaceAll()} disabled={!s.files.length || s.status === "running"}>
                  <ReplaceAll size={15} />
                </IconButton>
              </div>
            </div>
          )}
          <div className="search__details-toggle">
            <IconButton size="sm" label="Toggle Search Details" active={s.showDetails} onClick={() => updateForm({ showDetails: !s.showDetails })}>
              <MoreHorizontal size={15} />
            </IconButton>
          </div>
          {s.showDetails && (
            <>
              <label className="search__label">
                files to include
                <TextInput placeholder="e.g. *.ts, src/**" value={s.include} onChange={(e) => updateForm({ include: e.target.value })} onKeyDown={onKey} />
              </label>
              <label className="search__label">
                files to exclude
                <div className="search__field">
                  <TextInput placeholder="e.g. *.min.js, dist" value={s.exclude} onChange={(e) => updateForm({ exclude: e.target.value })} onKeyDown={onKey} />
                  <div className="search__toggles">
                    <Toggle on={s.useExcludes} label="Use Exclude Settings and Ignore Files" onClick={() => updateForm({ useExcludes: !s.useExcludes })}>
                      <span className="search__toggle-text">.gi</span>
                    </Toggle>
                  </div>
                </div>
              </label>
            </>
          )}
        </div>
      </div>

      {s.error && (
        <div className="search__error" role="alert">
          {s.error}
        </div>
      )}
      {!s.error && summary && (
        <div className="search__summary" aria-live="polite">
          {summary}
          {skipped.length > 0 && <span className="search__skipped"> · skipped {skipped.join(", ")}</span>}
        </div>
      )}

      <div className="search__results">
        {!root ? (
          <EmptyState icon={<Search size={26} strokeWidth={1.4} />} title="No folder open">
            Open a folder to search across its files. To search the current file, use Find ({shortcutFor("editor.find") ?? "Ctrl+F"}).
          </EmptyState>
        ) : rows.length === 0 ? null : (
          <VirtualList
            items={rows}
            rowHeight={ROW_HEIGHT}
            role="tree"
            ariaLabel="Search results"
            getKey={(r) => (r.kind === "file" ? r.file.path : `${r.file.path}:${r.index}`)}
            renderRow={(r) =>
              r.kind === "file" ? (
                <div
                  className="search__file"
                  role="treeitem"
                  aria-expanded={!s.collapsed[r.file.path]}
                  title={r.file.path}
                  onClick={() => toggleCollapsed(r.file.path)}
                >
                  <ChevronRight size={14} className={`search__chevron ${s.collapsed[r.file.path] ? "" : "is-open"}`} />
                  <FileIcon path={r.file.relative} />
                  <span className="search__file-name">{basename(r.file.relative)}</span>
                  <span className="search__file-dir">{dirname(r.file.relative)}</span>
                  <span className="search__count">{r.file.matches.length}</span>
                  <span className="search__row-actions">
                    {replacing && (
                      <IconButton size="sm" label="Replace in This File" onClick={(e) => { e.stopPropagation(); void replaceInFile(r.file.path); }}>
                        <Replace size={13} />
                      </IconButton>
                    )}
                    <IconButton size="sm" label="Dismiss" onClick={(e) => { e.stopPropagation(); dismissFile(r.file.path); }}>
                      <X size={13} />
                    </IconButton>
                  </span>
                </div>
              ) : (
                <div
                  className="search__match"
                  role="treeitem"
                  tabIndex={-1}
                  title={`Line ${r.match.line}, column ${r.match.col + 1}`}
                  onClick={() => void openMatch(r.file, r.match)}
                >
                  <Preview match={r.match} replacing={replacing} />
                  <span className="search__line">{r.match.line}</span>
                </div>
              )
            }
          />
        )}
      </div>
    </section>
  );
}
