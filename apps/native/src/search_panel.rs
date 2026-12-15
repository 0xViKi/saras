//! Workspace search: a side panel that searches every file under the open
//! folder with `saras-search` (the same engine as the Tauri app), and lists
//! the matches. Clicking a match opens the file at it.
//!
//! The search runs on a background thread and can be cancelled by starting
//! another. Open documents with unsaved changes are searched as shown in
//! the editor, not as saved on disk.

use gpui_kit::component::input::{Input, InputEvent, InputState};
use gpui_kit::component::{ActiveTheme as _, Sizable as _};
use gpui_kit::prelude::*;
use gpui_kit::*;
use saras_search::{FileMatches, SearchOverride, SearchQuery, SearchSummary};
use std::ops::Range;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

/// Where a match is, for the workbench to open. Lines are 1-based; columns
/// are UTF-16 code units, as `saras-search` reports them.
#[derive(Clone, Debug)]
pub struct OpenMatch {
    pub path: PathBuf,
    pub line: u32,
    pub col: u32,
    pub end_line: u32,
    pub end_col: u32,
}

pub enum SearchEvent {
    Open(OpenMatch),
}

impl EventEmitter<SearchEvent> for SearchPanel {}

enum RowKind {
    File {
        relative: SharedString,
        count: usize,
    },
    Match {
        preview: SharedString,
        /// Byte range of the match within `preview`.
        hit: Range<usize>,
        target: OpenMatch,
    },
}

enum Status {
    Idle,
    Running,
    Done(SearchSummary),
    Failed(String),
}

pub struct SearchPanel {
    pub query: Entity<InputState>,
    include: Entity<InputState>,
    exclude: Entity<InputState>,
    case_sensitive: bool,
    whole_word: bool,
    regex: bool,
    rows: Vec<RowKind>,
    status: Status,
    scroll: UniformListScrollHandle,
    cancel: Arc<AtomicBool>,
    _task: Option<Task<()>>,
    _subscriptions: Vec<Subscription>,
}

/// What the workbench supplies for a search.
pub struct SearchScope {
    pub root: PathBuf,
    pub overrides: Vec<SearchOverride>,
    pub include_hidden: bool,
    pub max_results: usize,
}

impl SearchPanel {
    pub fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let query = cx.new(|cx| InputState::new(window, cx).placeholder("Search"));
        let include = cx.new(|cx| InputState::new(window, cx).placeholder("Files to include"));
        let exclude = cx.new(|cx| InputState::new(window, cx).placeholder("Files to exclude"));
        let mut subs = Vec::new();
        for input in [&query, &include, &exclude] {
            subs.push(cx.subscribe(input, |_, _, ev: &InputEvent, cx| {
                if let InputEvent::PressEnter { .. } = ev {
                    cx.emit(SearchRequest);
                }
            }));
        }
        Self {
            query,
            include,
            exclude,
            case_sensitive: false,
            whole_word: false,
            regex: false,
            rows: Vec::new(),
            status: Status::Idle,
            scroll: UniformListScrollHandle::new(),
            cancel: Arc::new(AtomicBool::new(false)),
            _task: None,
            _subscriptions: subs,
        }
    }

    pub fn focus(&self, window: &mut Window, cx: &mut Context<Self>) {
        self.query.update(cx, |q, cx| q.focus(window, cx));
    }

    /// Put `text` in the search field (for example the editor's selection).
    pub fn set_query(&mut self, text: &str, window: &mut Window, cx: &mut Context<Self>) {
        let text = text.to_string();
        self.query.update(cx, |q, cx| q.set_value(text, window, cx));
    }

    fn globs(input: &Entity<InputState>, cx: &App) -> Vec<String> {
        input
            .read(cx)
            .value()
            .split(',')
            .map(|g| g.trim().to_string())
            .filter(|g| !g.is_empty())
            .collect()
    }

    pub fn run(&mut self, scope: SearchScope, cx: &mut Context<Self>) {
        let pattern = self.query.read(cx).value().to_string();
        self.cancel.store(true, Ordering::Relaxed);
        if pattern.is_empty() {
            self.rows.clear();
            self.status = Status::Idle;
            self._task = None;
            cx.notify();
            return;
        }
        let query = SearchQuery {
            pattern,
            is_regex: self.regex,
            case_sensitive: self.case_sensitive,
            whole_word: self.whole_word,
            include: Self::globs(&self.include, cx),
            exclude: Self::globs(&self.exclude, cx),
            use_ignore_files: true,
            include_hidden: scope.include_hidden,
            replacement: None,
            max_results: scope.max_results,
            max_file_bytes: saras_file_service::text::DEFAULT_MAX_BYTES,
        };
        let cancel = Arc::new(AtomicBool::new(false));
        self.cancel = cancel.clone();
        self.status = Status::Running;
        cx.notify();
        let work = cx.background_spawn(async move {
            let mut files = Vec::new();
            let result =
                saras_search::search(&scope.root, &query, &scope.overrides, &cancel, |f| {
                    files.push(f)
                });
            result.map(|summary| (files, summary))
        });
        self._task = Some(cx.spawn(async move |this, cx| {
            let result = work.await;
            let _ = this.update(cx, |this, cx| {
                match result {
                    Ok((mut files, summary)) => {
                        if summary.cancelled {
                            return;
                        }
                        files.sort_by(|a, b| a.relative.cmp(&b.relative));
                        this.rows = rows(files);
                        this.status = Status::Done(summary);
                    }
                    Err(e) => {
                        this.rows.clear();
                        this.status = Status::Failed(e.to_string());
                    }
                }
                this.scroll.scroll_to_item(0, ScrollStrategy::Top);
                cx.notify();
            });
        }));
    }

    fn status_text(&self) -> String {
        match &self.status {
            Status::Idle => "Press Enter to search the folder.".into(),
            Status::Running => "Searching…".into(),
            Status::Failed(e) => e.clone(),
            Status::Done(s) => {
                let mut text = format!(
                    "{} match{} in {} file{} ({} ms)",
                    s.matches,
                    if s.matches == 1 { "" } else { "es" },
                    s.files_matched,
                    if s.files_matched == 1 { "" } else { "s" },
                    s.elapsed_ms
                );
                if s.truncated {
                    text.push_str(", stopped at the match limit");
                }
                let skipped = s.skipped_binary + s.skipped_large + s.skipped_unreadable;
                if skipped > 0 {
                    text.push_str(&format!(", {skipped} files skipped"));
                }
                text
            }
        }
    }

    fn toggle(
        &self,
        id: &'static str,
        label: &'static str,
        title: &'static str,
        on: bool,
        set: fn(&mut Self),
        cx: &mut Context<Self>,
    ) -> impl IntoElement {
        let theme = cx.theme();
        let (accent, border, hover) = (theme.accent, theme.border, theme.list_hover);
        div()
            .id(id)
            .px_1p5()
            .py_0p5()
            .rounded_sm()
            .border_1()
            .border_color(if on { accent } else { border })
            .when(on, |d| d.bg(accent))
            .hover(move |s| s.bg(hover))
            .text_xs()
            .tooltip(move |window, cx| {
                gpui_kit::component::tooltip::Tooltip::new(title).build(window, cx)
            })
            .child(label)
            .on_click(cx.listener(move |this, _, _, cx| {
                set(this);
                cx.emit(SearchRequest);
                cx.notify();
            }))
    }
}

/// The panel asks the workbench to run a search (it knows the folder and
/// the unsaved documents).
pub struct SearchRequest;
impl EventEmitter<SearchRequest> for SearchPanel {}

fn rows(files: Vec<FileMatches>) -> Vec<RowKind> {
    let mut out = Vec::new();
    for f in files {
        out.push(RowKind::File {
            relative: f.relative.clone().into(),
            count: f.matches.len(),
        });
        let path = PathBuf::from(&f.path);
        for m in f.matches {
            let hit = utf16_range_to_bytes(&m.preview, m.preview_start, m.preview_end);
            let (preview, hit) = lead_in(&m.preview, hit);
            out.push(RowKind::Match {
                preview: preview.into(),
                hit,
                target: OpenMatch {
                    path: path.clone(),
                    line: m.line,
                    col: m.col,
                    end_line: m.end_line,
                    end_col: m.end_col,
                },
            });
        }
    }
    out
}

/// Keep at most a few words before the match, so it is visible in the
/// narrow panel.
fn lead_in(preview: &str, hit: Range<usize>) -> (String, Range<usize>) {
    const BEFORE: usize = 16;
    let before = preview[..hit.start].chars().count();
    if before <= BEFORE + 4 {
        return (preview.to_string(), hit);
    }
    let cut = preview[..hit.start]
        .char_indices()
        .nth(before - BEFORE)
        .map_or(hit.start, |(i, _)| i);
    let text = format!("…{}", &preview[cut..]);
    let shift = "…".len();
    (text, hit.start - cut + shift..hit.end - cut + shift)
}

/// Byte range in `s` for a range in UTF-16 code units.
fn utf16_range_to_bytes(s: &str, start: u32, end: u32) -> Range<usize> {
    let mut units = 0u32;
    let (mut from, mut to) = (s.len(), s.len());
    for (i, c) in s.char_indices() {
        if units == start {
            from = from.min(i);
        }
        if units >= end {
            to = i;
            break;
        }
        units += c.len_utf16() as u32;
    }
    from.min(to)..to
}

impl Render for SearchPanel {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let status = self.status_text();
        let theme = cx.theme();
        let (muted, hover, highlight) = (
            theme.muted_foreground,
            theme.list_hover,
            theme.yellow.opacity(0.35),
        );
        let toggles = div()
            .flex()
            .gap_1()
            .child(self.toggle(
                "case",
                "Aa",
                "Match case",
                self.case_sensitive,
                |s| s.case_sensitive = !s.case_sensitive,
                cx,
            ))
            .child(self.toggle(
                "word",
                "ab|",
                "Whole word",
                self.whole_word,
                |s| s.whole_word = !s.whole_word,
                cx,
            ))
            .child(self.toggle(
                "regex",
                ".*",
                "Regular expression",
                self.regex,
                |s| s.regex = !s.regex,
                cx,
            ));
        let list = uniform_list(
            "search-results",
            self.rows.len(),
            cx.processor(move |this, range: Range<usize>, _window, cx| {
                range
                    .filter_map(|ix| this.rows.get(ix).map(|r| (ix, r)))
                    .map(|(ix, row)| match row {
                        RowKind::File { relative, count } => div()
                            .id(ix)
                            .h(px(22.0))
                            .px_2()
                            .flex()
                            .items_center()
                            .gap_2()
                            .whitespace_nowrap()
                            .overflow_hidden()
                            .child(relative.clone())
                            .child(div().text_color(muted).child(count.to_string())),
                        RowKind::Match {
                            preview,
                            hit,
                            target,
                        } => {
                            let target = target.clone();
                            let text = StyledText::new(preview.clone()).with_highlights([(
                                hit.clone(),
                                HighlightStyle {
                                    background_color: Some(highlight),
                                    ..Default::default()
                                },
                            )]);
                            div()
                                .id(ix)
                                .h(px(22.0))
                                .pl(px(22.0))
                                .pr_2()
                                .flex()
                                .items_center()
                                .whitespace_nowrap()
                                .overflow_hidden()
                                .hover(move |s| s.bg(hover))
                                .child(text)
                                .on_click(cx.listener(move |_, _, _, cx| {
                                    cx.emit(SearchEvent::Open(target.clone()));
                                }))
                        }
                    })
                    .collect()
            }),
        )
        .track_scroll(&self.scroll)
        .flex_1();
        div()
            .size_full()
            .flex()
            .flex_col()
            .gap_1p5()
            .p_2()
            .child(Input::new(&self.query).small())
            .child(toggles)
            .child(Input::new(&self.include).small())
            .child(Input::new(&self.exclude).small())
            .child(div().text_xs().text_color(muted).child(status))
            .child(list)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    // `gpui_kit::*` brings GPUI's own `test` attribute into scope.
    use core::prelude::v1::test;

    #[test]
    fn long_previews_start_near_the_match() {
        let (text, hit) = lead_in("short PathBuf", 6..13);
        assert_eq!((text.as_str(), hit), ("short PathBuf", 6..13));
        let line =
            "pub fn parse_args(args: impl IntoIterator<Item = std::ffi::OsString>) -> PathBuf";
        let start = line.find("OsString").unwrap();
        let (text, hit) = lead_in(line, start..start + 8);
        assert!(text.starts_with('…'));
        assert_eq!(&text[hit], "OsString");
        assert!(text.chars().count() < line.chars().count());
    }

    #[test]
    fn utf16_ranges() {
        assert_eq!(utf16_range_to_bytes("abc def", 4, 7), 4..7);
        // "é" is 1 UTF-16 unit but 2 bytes; "😀" is 2 units and 4 bytes.
        assert_eq!(utf16_range_to_bytes("é😀x", 1, 3), 2..6);
        assert_eq!(utf16_range_to_bytes("é😀x", 3, 4), 6..7);
        // Out of range clamps to the end.
        assert_eq!(utf16_range_to_bytes("ab", 5, 9), 2..2);
    }
}
