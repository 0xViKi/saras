use crate::doc::Snapshot;
use saras_core::CoreResult;
use saras_search::{CompiledQuery, SearchQuery};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use ts_rs::TS;

/// Lines longer than this are searched in their first part only.
const SEARCH_LINE_BYTES: usize = 1 << 20;
const PREVIEW_CHARS: usize = 160;

#[derive(Debug, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LargeSearchQuery {
    pub pattern: String,
    #[serde(default)]
    pub is_regex: bool,
    #[serde(default)]
    pub case_sensitive: bool,
    #[serde(default)]
    pub whole_word: bool,
    #[ts(type = "number")]
    pub max_results: usize,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LargeMatch {
    /// 0-based line.
    #[ts(type = "number")]
    pub line: u64,
    /// Start and end in UTF-16 units within the line.
    pub col: u32,
    pub end_col: u32,
    pub preview: String,
}

#[derive(Debug, Clone, Default, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LargeSearchSummary {
    #[ts(type = "number")]
    pub matches: u64,
    #[ts(type = "number")]
    pub lines_searched: u64,
    pub limit_hit: bool,
    pub cancelled: bool,
    /// Some lines were longer than the search limit and only partly searched.
    pub long_lines: bool,
}

fn utf16(s: &str) -> u32 {
    s.encode_utf16().count() as u32
}

/// Search the whole document, sending matches in batches.
pub fn search(
    snap: &Snapshot,
    query: &LargeSearchQuery,
    cancel: &AtomicBool,
    mut on_batch: impl FnMut(Vec<LargeMatch>, u64),
) -> CoreResult<LargeSearchSummary> {
    let compiled = CompiledQuery::new(&SearchQuery {
        pattern: query.pattern.clone(),
        is_regex: query.is_regex,
        case_sensitive: query.case_sensitive,
        whole_word: query.whole_word,
        include: vec![],
        exclude: vec![],
        use_ignore_files: false,
        include_hidden: false,
        replacement: None,
        max_results: query.max_results,
        max_file_bytes: u64::MAX,
    })?;
    let total = snap.total_lines();
    let mut summary = LargeSearchSummary::default();
    let mut batch = Vec::new();
    let mut last = Instant::now();
    let mut line = 0u64;
    snap.for_each_line(0, total, SEARCH_LINE_BYTES, |l| {
        if cancel.load(Ordering::Relaxed) {
            summary.cancelled = true;
            return false;
        }
        summary.long_lines |= l.truncated > 0;
        for m in compiled.regex.find_iter(&l.text) {
            if m.start() == m.end() {
                continue;
            }
            if summary.matches as usize >= query.max_results {
                summary.limit_hit = true;
                break;
            }
            summary.matches += 1;
            let before = &l.text[..m.start()];
            let lead = before.chars().rev().take(40).count();
            let preview_start = before.len()
                - before
                    .chars()
                    .rev()
                    .take(lead)
                    .map(char::len_utf8)
                    .sum::<usize>();
            let preview: String = l.text[preview_start..]
                .chars()
                .take(PREVIEW_CHARS)
                .collect();
            batch.push(LargeMatch {
                line,
                col: utf16(before),
                end_col: utf16(&l.text[..m.end()]),
                preview,
            });
        }
        line += 1;
        summary.lines_searched = line;
        if !batch.is_empty() && (batch.len() >= 500 || last.elapsed() > Duration::from_millis(80)) {
            on_batch(std::mem::take(&mut batch), line);
            last = Instant::now();
        }
        !summary.limit_hit
    })?;
    if !batch.is_empty() || summary.lines_searched > 0 {
        on_batch(batch, summary.lines_searched);
    }
    Ok(summary)
}
