import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { fuzzyFilter, type FuzzyMatch } from "../fuzzy";
import { Modal } from "./Modal";
import { VirtualList, type VirtualListHandle } from "./VirtualList";

export interface PickerItem {
  id: string;
  label: string;
  /** Secondary text, e.g. the folder of a file or a command's category. */
  detail?: string;
  icon?: ReactNode;
  /** Right-aligned hint, e.g. a keyboard shortcut. */
  hint?: string;
}

export interface PickerProps<T extends PickerItem> {
  open: boolean;
  onClose: () => void;
  items: readonly T[];
  onPick: (item: T) => void;
  placeholder: string;
  /** Text matched against the query. Defaults to `detail/label`. */
  matchText?: (item: T) => string;
  emptyText?: string;
  /** Shown above the list, e.g. "Indexing…". */
  status?: ReactNode;
  initialQuery?: string;
  /** Rows built from the query and shown first, unfiltered (e.g.
   *  "Create branch <query>"). */
  extraItems?: (query: string) => T[];
  /** Called when the query changes (including on open), for pickers
   *  whose items come from a search. */
  onQueryChange?: (query: string) => void;
  /** Skip fuzzy filtering: `items` are already the results for the query. */
  unfiltered?: boolean;
}

const ROW = 30;

/** Keyboard-driven fuzzy picker used by the command palette, quick open and
 *  other selectors. */
export function Picker<T extends PickerItem>({
  open,
  onClose,
  items,
  onPick,
  placeholder,
  matchText,
  emptyText = "No results",
  status,
  initialQuery = "",
  extraItems,
  onQueryChange,
  unfiltered,
}: PickerProps<T>) {
  const [query, setQuery] = useState(initialQuery);
  const [active, setActive] = useState(0);
  const list = useRef<VirtualListHandle>(null);

  useEffect(() => {
    if (open) {
      setQuery(initialQuery);
      setActive(0);
    }
  }, [open, initialQuery]);

  useEffect(() => {
    if (open) onQueryChange?.(query);
  }, [open, query, onQueryChange]);

  const results = useMemo(() => {
    const text = matchText ?? ((i: T) => (i.detail ? `${i.detail}/${i.label}` : i.label));
    const extra = (extraItems?.(query) ?? []).map((item) => ({ item, match: null as FuzzyMatch | null, offset: 0 }));
    if (!query.trim() || unfiltered) return [...extra, ...items.slice(0, 2000).map((item) => ({ item, match: null as FuzzyMatch | null, offset: 0 }))];
    return [
      ...extra,
      ...fuzzyFilter(items, query, text, 2000).map((r) => ({
        ...r,
        offset: text(r.item).length - r.item.label.length,
      })),
    ];
  }, [items, query, matchText, extraItems, unfiltered]);

  useEffect(() => list.current?.scrollToIndex(active), [active]);

  const pick = (i: number) => {
    const r = results[i];
    if (!r) return;
    onClose();
    onPick(r.item);
  };

  return (
    <Modal open={open} onClose={onClose} label={placeholder} placement="top" width={620} className="ui-picker">
      <input
        className="ui-picker__input"
        autoFocus
        placeholder={placeholder}
        value={query}
        spellCheck={false}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") setActive((a) => Math.min(results.length - 1, a + 1));
          else if (e.key === "ArrowUp") setActive((a) => Math.max(0, a - 1));
          else if (e.key === "PageDown") setActive((a) => Math.min(results.length - 1, a + 10));
          else if (e.key === "PageUp") setActive((a) => Math.max(0, a - 10));
          else if (e.key === "Enter") pick(active);
          else return;
          e.preventDefault();
        }}
        role="combobox"
        aria-expanded="true"
        aria-controls="ui-picker-list"
      />
      {status && <div className="ui-picker__status">{status}</div>}
      {results.length === 0 ? (
        <div className="ui-picker__empty">{emptyText}</div>
      ) : (
        <div className="ui-picker__list" id="ui-picker-list" style={{ height: Math.min(results.length, 12) * ROW }}>
          <VirtualList
            ref={list}
            items={results}
            rowHeight={ROW}
            role="listbox"
            getKey={(r) => r.item.id}
            renderRow={(r, i) => (
              <div
                role="option"
                aria-selected={i === active}
                className={`ui-picker__row ${i === active ? "is-active" : ""}`}
                onMouseMove={() => i !== active && setActive(i)}
                onClick={() => pick(i)}
              >
                {r.item.icon && <span className="ui-picker__icon">{r.item.icon}</span>}
                <span className="ui-picker__label">
                  <Highlighted text={r.item.label} indices={r.match?.indices ?? []} offset={r.offset} />
                </span>
                {r.item.detail && <span className="ui-picker__detail">{r.item.detail}</span>}
                {r.item.hint && <span className="ui-picker__hint">{r.item.hint}</span>}
              </div>
            )}
          />
        </div>
      )}
    </Modal>
  );
}

function Highlighted({ text, indices, offset }: { text: string; indices: number[]; offset: number }) {
  const set = new Set(indices.map((i) => i - offset).filter((i) => i >= 0));
  if (set.size === 0) return <>{text}</>;
  return (
    <>
      {[...text].map((c, i) => (set.has(i) ? <mark key={i}>{c}</mark> : <span key={i}>{c}</span>))}
    </>
  );
}
