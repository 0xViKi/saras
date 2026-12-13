/**
 * In-file find and replace: a panel with match count, case / whole word /
 * regular expression toggles, find in selection, and replace one / all.
 *
 * Patterns use JavaScript regular expression syntax (the editor's own
 * engine). Outside regex mode, `\n` and `\t` in the search and replacement
 * text stand for a line break and a tab, so multi-line text can be found
 * in either mode.
 */
import { SearchQuery } from "@codemirror/search";
import {
  EditorSelection,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type Transaction,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  showPanel,
  type DecorationSet,
  type Panel,
  type ViewUpdate,
} from "@codemirror/view";

export interface FindOptions {
  search: string;
  replace: string;
  caseSensitive: boolean;
  regexp: boolean;
  wholeWord: boolean;
  showReplace: boolean;
}

export interface FindRange {
  from: number;
  to: number;
}

interface FindState {
  open: boolean;
  options: FindOptions;
  /** Ranges to search in ("find in selection"), or null for the document. */
  scope: readonly FindRange[] | null;
}

interface Match extends FindRange {
  match: RegExpExecArray | null;
}

/** Counting stops after this many matches or this much time. */
const COUNT_LIMIT = 9_999;
const COUNT_BUDGET_MS = 40;

const DEFAULT_OPTIONS: FindOptions = {
  search: "",
  replace: "",
  caseSensitive: false,
  regexp: false,
  wholeWord: false,
  showReplace: false,
};

export const setFindOptions = StateEffect.define<Partial<FindOptions> & { open?: boolean }>();
export const setFindScope = StateEffect.define<readonly FindRange[] | null>();

export const findField = StateField.define<FindState>({
  create: () => ({ open: false, options: DEFAULT_OPTIONS, scope: null }),
  update(value, tr: Transaction) {
    let next = value;
    if (tr.docChanged && next.scope) {
      const scope = next.scope
        .map((r) => ({ from: tr.changes.mapPos(r.from, 1), to: tr.changes.mapPos(r.to, -1) }))
        .filter((r) => r.to > r.from);
      next = { ...next, scope: scope.length ? scope : null };
    }
    for (const e of tr.effects) {
      if (e.is(setFindOptions)) {
        const { open, ...options } = e.value;
        next = { ...next, open: open ?? next.open, options: { ...next.options, ...options } };
        if (open === false) next = { ...next, scope: null };
      } else if (e.is(setFindScope)) {
        next = { ...next, scope: e.value && e.value.length ? e.value : null };
      }
    }
    return next;
  },
  provide: (f) => showPanel.from(f, (s) => (s.open ? createFindPanel : null)),
});

function findState(state: EditorState): FindState {
  return state.field(findField, false) ?? { open: false, options: DEFAULT_OPTIONS, scope: null };
}

export function queryFor(options: FindOptions): SearchQuery {
  return new SearchQuery({
    search: options.search,
    caseSensitive: options.caseSensitive,
    regexp: options.regexp,
    wholeWord: options.wholeWord,
    replace: options.replace,
    literal: false,
  });
}

function activeQuery(state: EditorState): SearchQuery | null {
  const { options } = findState(state);
  if (!options.search) return null;
  const q = queryFor(options);
  return q.valid ? q : null;
}

/** Non-empty matches of `query` inside `scope` (or the whole document). */
export function* findMatches(
  state: EditorState,
  query: SearchQuery,
  scope: readonly FindRange[] | null = null,
  from = 0,
  to = state.doc.length,
): Generator<Match> {
  const ranges = scope ?? [{ from: 0, to: state.doc.length }];
  for (const r of ranges) {
    const a = Math.max(r.from, from);
    const b = Math.min(r.to, to);
    if (a >= b) continue;
    const cursor = query.getCursor(state, a, b);
    for (let n = cursor.next(); !n.done; n = cursor.next()) {
      const v = n.value as { from: number; to: number; match?: RegExpExecArray };
      if (v.to > v.from) yield { from: v.from, to: v.to, match: v.match ?? null };
    }
  }
}

function unquote(text: string): string {
  return text.replace(/\\([nrt\\])/g, (_, ch: string) => (ch === "n" ? "\n" : ch === "r" ? "\r" : ch === "t" ? "\t" : "\\"));
}

/** The text that replaces `m`, with `$&`, `$1` and `$<name>` expanded in
 * regex mode. */
export function replacementFor(query: SearchQuery, m: Match): string {
  const text = unquote(query.replace);
  if (!query.regexp || !m.match) return text;
  const match = m.match;
  return text.replace(/\$([$&]|\d{1,2}|<[^>]*>)/g, (all, ref: string) => {
    if (ref === "$") return "$";
    if (ref === "&") return match[0];
    if (ref.startsWith("<")) return match.groups?.[ref.slice(1, -1)] ?? "";
    const n = Number(ref);
    return n < match.length ? (match[n] ?? "") : all;
  });
}

export interface MatchCount {
  total: number;
  /** 1-based index of the match the main selection covers, or 0. */
  current: number;
  /** Counting stopped early; `total` is a lower bound. */
  partial: boolean;
}

export function countMatches(state: EditorState): MatchCount {
  const q = activeQuery(state);
  if (!q) return { total: 0, current: 0, partial: false };
  const sel = state.selection.main;
  const deadline = performance.now() + COUNT_BUDGET_MS;
  let total = 0;
  let current = 0;
  for (const m of findMatches(state, q, findState(state).scope)) {
    total++;
    if (m.from === sel.from && m.to === sel.to) current = total;
    if (total >= COUNT_LIMIT || (total % 64 === 0 && performance.now() > deadline)) {
      return { total, current, partial: true };
    }
  }
  return { total, current, partial: false };
}

function select(view: EditorView, m: FindRange): void {
  view.dispatch({
    selection: EditorSelection.single(m.from, m.to),
    effects: EditorView.scrollIntoView(m.from, { y: "center" }),
    userEvent: "select.search",
  });
}

export function findNextMatch(view: EditorView): boolean {
  const q = activeQuery(view.state);
  if (!q) return openFind(view);
  const { scope } = findState(view.state);
  const after = view.state.selection.main.to;
  const next = findMatches(view.state, q, scope, after).next();
  const m = next.done ? findMatches(view.state, q, scope).next() : next;
  if (!m.done) select(view, m.value);
  return true;
}

export function findPreviousMatch(view: EditorView): boolean {
  const q = activeQuery(view.state);
  if (!q) return openFind(view);
  const { scope } = findState(view.state);
  const before = view.state.selection.main.from;
  let last: Match | null = null;
  let lastBefore: Match | null = null;
  for (const m of findMatches(view.state, q, scope)) {
    if (m.to <= before) lastBefore = m;
    last = m;
  }
  const target = lastBefore ?? last;
  if (target) select(view, target);
  return true;
}

export function selectAllMatches(view: EditorView): boolean {
  const q = activeQuery(view.state);
  if (!q) return false;
  const ranges = [...findMatches(view.state, q, findState(view.state).scope)].map((m) =>
    EditorSelection.range(m.from, m.to),
  );
  if (!ranges.length) return false;
  view.dispatch({ selection: EditorSelection.create(ranges), userEvent: "select.search.matches" });
  view.focus();
  return true;
}

/** Replace the selected match (if the selection is one) and select the next. */
export function replaceNextMatch(view: EditorView): boolean {
  const q = activeQuery(view.state);
  if (!q) return false;
  const { scope } = findState(view.state);
  const sel = view.state.selection.main;
  const current = findMatches(view.state, q, scope, sel.from, sel.to).next();
  if (current.done || current.value.from !== sel.from || current.value.to !== sel.to) {
    return findNextMatch(view);
  }
  const insert = replacementFor(q, current.value);
  view.dispatch({
    changes: { from: sel.from, to: sel.to, insert },
    selection: EditorSelection.cursor(sel.from + insert.length),
    userEvent: "input.replace",
  });
  return findNextMatch(view);
}

/** Replace every match in scope in one undoable step. Returns the count. */
export function replaceAllMatches(view: EditorView): number {
  const q = activeQuery(view.state);
  if (!q) return 0;
  const changes = [...findMatches(view.state, q, findState(view.state).scope)].map((m) => ({
    from: m.from,
    to: m.to,
    insert: replacementFor(q, m),
  }));
  if (!changes.length) return 0;
  view.dispatch({ changes, userEvent: "input.replace.all" });
  return changes.length;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function focusPanelInput(view: EditorView, which: "find" | "replace"): void {
  const input = view.dom.querySelector<HTMLInputElement>(`.cm-saras-find [data-field=${which}]`);
  input?.focus();
  input?.select();
}

function open(view: EditorView, showReplace: boolean): boolean {
  const { options } = findState(view.state);
  const sel = view.state.selection.main;
  const patch: Partial<FindOptions> & { open: boolean } = { open: true };
  if (showReplace) patch.showReplace = true;
  if (!sel.empty) {
    const text = view.state.sliceDoc(sel.from, sel.to);
    if (!text.includes("\n") && text.length <= 200) patch.search = options.regexp ? escapeRegExp(text) : text;
  }
  view.dispatch({ effects: setFindOptions.of(patch) });
  focusPanelInput(view, showReplace && (patch.search ?? options.search) ? "replace" : "find");
  return true;
}

export const openFind = (view: EditorView): boolean => open(view, false);
export const openReplace = (view: EditorView): boolean => open(view, true);

export function closeFind(view: EditorView): boolean {
  if (!findState(view.state).open) return false;
  view.dispatch({ effects: setFindOptions.of({ open: false }) });
  view.focus();
  return true;
}

export function toggleFindInSelection(view: EditorView): boolean {
  const { scope } = findState(view.state);
  if (scope) {
    view.dispatch({ effects: setFindScope.of(null) });
    return true;
  }
  const ranges = view.state.selection.ranges.filter((r) => !r.empty).map((r) => ({ from: r.from, to: r.to }));
  if (!ranges.length) return false;
  view.dispatch({ effects: setFindScope.of(ranges) });
  return true;
}

export function isFindOpen(state: EditorState): boolean {
  return findState(state).open;
}

// ---- Highlighting --------------------------------------------------------

const matchMark = Decoration.mark({ class: "cm-searchMatch" });
const currentMark = Decoration.mark({ class: "cm-searchMatch cm-searchMatch-selected" });
const scopeMark = Decoration.mark({ class: "cm-findScope" });

const highlighter = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(u: ViewUpdate) {
      if (
        u.docChanged ||
        u.selectionSet ||
        u.viewportChanged ||
        u.startState.field(findField, false) !== u.state.field(findField, false)
      ) {
        this.decorations = this.build(u.view);
      }
    }
    build(view: EditorView): DecorationSet {
      const fs = findState(view.state);
      if (!fs.open) return Decoration.none;
      const marks = [];
      const sel = view.state.selection.main;
      const q = activeQuery(view.state);
      if (fs.scope) for (const r of fs.scope) marks.push(scopeMark.range(r.from, r.to));
      if (q) {
        for (const { from, to } of view.visibleRanges) {
          let n = 0;
          for (const m of findMatches(view.state, q, fs.scope, from, to)) {
            const current = m.from === sel.from && m.to === sel.to;
            marks.push((current ? currentMark : matchMark).range(m.from, m.to));
            if (++n > 2000) break;
          }
        }
      }
      return Decoration.set(marks, true);
    }
  },
  { decorations: (v) => v.decorations },
);

// ---- Panel ---------------------------------------------------------------

const ICONS = {
  chevron: '<path d="m9 18 6-6-6-6"/>',
  up: '<path d="m18 15-6-6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  selection: '<path d="M3 6h18"/><path d="M7 12h10"/><path d="M10 18h4"/>',
  replace: '<path d="M4 7h11l-3-3"/><path d="M20 17H9l3 3"/>',
  replaceAll: '<path d="M4 6h11l-3-3"/><path d="M20 14H9l3 3"/><path d="M4 20h7"/>',
};

function icon(name: keyof typeof ICONS): string {
  return `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string>, html?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (html !== undefined) node.innerHTML = html;
  return node;
}

function createFindPanel(view: EditorView): Panel {
  const dom = el("div", { class: "cm-saras-find", role: "search", "aria-label": "Find and replace" });
  const expand = el("button", { type: "button", class: "cm-saras-find__expand", title: "Toggle Replace" }, icon("chevron"));
  const rows = el("div", { class: "cm-saras-find__rows" });
  const findRow = el("div", { class: "cm-saras-find__row" });
  const replaceRow = el("div", { class: "cm-saras-find__row" });
  const find = el("input", {
    class: "cm-textfield",
    "data-field": "find",
    "main-field": "true",
    placeholder: "Find",
    "aria-label": "Find",
    spellcheck: "false",
  });
  const replace = el("input", {
    class: "cm-textfield",
    "data-field": "replace",
    placeholder: "Replace",
    "aria-label": "Replace",
    spellcheck: "false",
  });
  const toggle = (label: string, title: string) =>
    el("button", { type: "button", class: "cm-saras-find__toggle", title, "aria-pressed": "false" }, label);
  const caseBtn = toggle("Aa", "Match Case (Alt+C)");
  const wordBtn = toggle('<span style="text-decoration:underline">ab</span>', "Match Whole Word (Alt+W)");
  const regexBtn = toggle(".*", "Use Regular Expression (Alt+R)");
  const count = el("span", { class: "cm-saras-find__count", "aria-live": "polite" });
  const btn = (name: keyof typeof ICONS, title: string) =>
    el("button", { type: "button", class: "cm-saras-find__btn", title, "aria-label": title }, icon(name));
  const prevBtn = btn("up", "Previous Match (Shift+Enter)");
  const nextBtn = btn("down", "Next Match (Enter)");
  const scopeBtn = btn("selection", "Find in Selection (Alt+L)");
  scopeBtn.setAttribute("aria-pressed", "false");
  scopeBtn.classList.add("cm-saras-find__toggle");
  const closeBtn = btn("close", "Close (Escape)");
  const replaceBtn = btn("replace", "Replace (Enter)");
  const replaceAllBtn = btn("replaceAll", "Replace All (Ctrl+Alt+Enter)");
  const error = el("div", { class: "cm-saras-find__error", role: "alert" });

  findRow.append(find, caseBtn, wordBtn, regexBtn, count, prevBtn, nextBtn, scopeBtn, closeBtn);
  replaceRow.append(replace, replaceBtn, replaceAllBtn);
  rows.append(findRow, replaceRow, error);
  dom.append(expand, rows);

  const set = (patch: Partial<FindOptions>) => view.dispatch({ effects: setFindOptions.of(patch) });
  const flip = (key: "caseSensitive" | "wholeWord" | "regexp") => set({ [key]: !findState(view.state).options[key] });

  find.addEventListener("input", () => set({ search: find.value }));
  replace.addEventListener("input", () => set({ replace: replace.value }));
  expand.addEventListener("click", () => set({ showReplace: !findState(view.state).options.showReplace }));
  caseBtn.addEventListener("click", () => flip("caseSensitive"));
  wordBtn.addEventListener("click", () => flip("wholeWord"));
  regexBtn.addEventListener("click", () => flip("regexp"));
  prevBtn.addEventListener("click", () => findPreviousMatch(view));
  nextBtn.addEventListener("click", () => findNextMatch(view));
  scopeBtn.addEventListener("click", () => toggleFindInSelection(view));
  closeBtn.addEventListener("click", () => closeFind(view));
  replaceBtn.addEventListener("click", () => replaceNextMatch(view));
  replaceAllBtn.addEventListener("click", () => replaceAllMatches(view));

  dom.addEventListener("keydown", (e) => {
    const target = e.target;
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === "Escape") {
      e.preventDefault();
      closeFind(view);
    } else if (e.key === "Enter" && target === replace) {
      e.preventDefault();
      if (mod && e.altKey) replaceAllMatches(view);
      else replaceNextMatch(view);
    } else if (e.key === "Enter" && target === find) {
      e.preventDefault();
      if (e.altKey) selectAllMatches(view);
      else if (e.shiftKey) findPreviousMatch(view);
      else findNextMatch(view);
    } else if (e.altKey && !mod && !e.shiftKey) {
      const action = { KeyC: () => flip("caseSensitive"), KeyW: () => flip("wholeWord"), KeyR: () => flip("regexp"), KeyL: () => toggleFindInSelection(view) }[e.code];
      if (action) {
        e.preventDefault();
        action();
      }
    } else if (e.key === "F3") {
      e.preventDefault();
      if (e.shiftKey) findPreviousMatch(view);
      else findNextMatch(view);
    } else {
      return;
    }
    // Keys handled here must not reach the application's shortcuts.
    e.stopPropagation();
  });

  const render = (state: EditorState) => {
    const fs = findState(state);
    const o = fs.options;
    if (find.value !== o.search) find.value = o.search;
    if (replace.value !== o.replace) replace.value = o.replace;
    caseBtn.setAttribute("aria-pressed", String(o.caseSensitive));
    wordBtn.setAttribute("aria-pressed", String(o.wholeWord));
    regexBtn.setAttribute("aria-pressed", String(o.regexp));
    scopeBtn.setAttribute("aria-pressed", String(!!fs.scope));
    replaceRow.hidden = !o.showReplace;
    expand.classList.toggle("is-open", o.showReplace);
    expand.setAttribute("aria-expanded", String(o.showReplace));
    const q = o.search ? queryFor(o) : null;
    let message = "";
    if (q && !q.valid) {
      try {
        new RegExp(o.search, "u");
      } catch (err) {
        message = err instanceof Error ? err.message : "Invalid regular expression";
      }
      message ||= "Invalid regular expression";
    }
    error.textContent = message;
    error.hidden = !message;
    find.classList.toggle("is-invalid", !!message);
    if (!o.search || message) {
      count.textContent = o.search ? "" : "No results";
      count.classList.toggle("is-empty", !!o.search);
    } else {
      const c = countMatches(state);
      const total = c.partial ? `${c.total}+` : String(c.total);
      count.textContent = c.total === 0 ? "No results" : `${c.current || "?"} of ${total}`;
      count.classList.toggle("is-empty", c.total === 0);
    }
    const none = !q || !q.valid;
    for (const b of [prevBtn, nextBtn, replaceBtn, replaceAllBtn]) b.toggleAttribute("disabled", none);
  };

  return {
    dom,
    top: true,
    mount: () => render(view.state),
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet || u.startState.field(findField, false) !== u.state.field(findField, false)) {
        render(u.state);
      }
    },
  };
}

/** The find panel, its state and match highlighting. */
export function findAndReplace(): Extension {
  return [findField, highlighter];
}
