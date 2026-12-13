use crate::query::{CompiledQuery, SearchQuery};
use ignore::overrides::OverrideBuilder;
use ignore::{WalkBuilder, WalkState};
use saras_core::{CoreError, CoreResult, ErrorKind, FileStamp};
use saras_file_service::{detect, read_text, ReadOptions};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::time::Instant;
use ts_rs::TS;

/// Longest preview line sent to the UI, in characters.
const PREVIEW_CHARS: usize = 240;
/// Characters kept before a match when a long line is shortened.
const PREVIEW_LEAD: usize = 60;

/// Text to search instead of a file's contents: an open editor with unsaved
/// changes, so results match what the user sees.
#[derive(Debug, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SearchOverride {
    pub path: String,
    pub content: String,
}

/// One match. Lines are 1-based; columns are UTF-16 code units from the
/// start of the line, which is what the editor uses.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SearchMatch {
    pub line: u32,
    pub col: u32,
    pub end_line: u32,
    pub end_col: u32,
    /// The line holding the start of the match, without leading
    /// whitespace, shortened around the match when long.
    pub preview: String,
    /// Match range within `preview`, in UTF-16 code units.
    pub preview_start: u32,
    pub preview_end: u32,
    /// The text the match would be replaced with, when replacing.
    pub replacement: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FileMatches {
    pub path: String,
    /// Path relative to the root, with `/` separators.
    pub relative: String,
    pub matches: Vec<SearchMatch>,
    /// The file's stamp when it was read; `None` when an override was
    /// searched instead of the file.
    pub stamp: Option<FileStamp>,
}

#[derive(Debug, Clone, Default, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SearchSummary {
    pub files_searched: u32,
    pub files_matched: u32,
    pub matches: u32,
    /// The match limit was reached; more matches may exist.
    pub truncated: bool,
    pub cancelled: bool,
    pub skipped_binary: u32,
    pub skipped_large: u32,
    pub skipped_unreadable: u32,
    #[ts(type = "number")]
    pub elapsed_ms: u64,
}

#[derive(Default)]
struct Counters {
    searched: AtomicUsize,
    binary: AtomicUsize,
    large: AtomicUsize,
    unreadable: AtomicUsize,
    matches: AtomicUsize,
}

/// Search the files under `root`, calling `sink` once for each file with
/// matches, in no particular order. Files are searched in parallel. Setting
/// `cancel` stops the search at the next file boundary.
pub fn search(
    root: &Path,
    query: &SearchQuery,
    overrides: &[SearchOverride],
    cancel: &AtomicBool,
    mut sink: impl FnMut(FileMatches),
) -> CoreResult<SearchSummary> {
    let started = Instant::now();
    if !root.is_dir() {
        return Err(CoreError::InvalidPath(format!(
            "{} is not a directory",
            root.display()
        )));
    }
    let compiled = CompiledQuery::new(query)?;
    let overrides: HashMap<PathBuf, &str> = overrides
        .iter()
        .map(|o| (PathBuf::from(&o.path), o.content.as_str()))
        .collect();

    let mut globs = OverrideBuilder::new(root);
    for g in query
        .include
        .iter()
        .map(|g| g.trim())
        .filter(|g| !g.is_empty())
    {
        globs
            .add(g)
            .map_err(|e| CoreError::InvalidInput(format!("include pattern {g}: {e}")))?;
    }
    for g in query
        .exclude
        .iter()
        .map(|g| g.trim())
        .filter(|g| !g.is_empty())
    {
        globs
            .add(&format!("!{}", g.trim_start_matches('!')))
            .map_err(|e| CoreError::InvalidInput(format!("exclude pattern {g}: {e}")))?;
    }
    let globs = globs
        .build()
        .map_err(|e| CoreError::InvalidInput(e.to_string()))?;

    let walker = WalkBuilder::new(root)
        .hidden(!query.include_hidden)
        .ignore(query.use_ignore_files)
        .git_ignore(query.use_ignore_files)
        .git_global(query.use_ignore_files)
        .git_exclude(query.use_ignore_files)
        .parents(query.use_ignore_files)
        .require_git(false)
        .follow_links(false)
        .overrides(globs)
        .filter_entry(|e| e.file_name() != ".git")
        .build_parallel();

    let counters = Counters::default();
    let limit_hit = AtomicBool::new(false);
    let (tx, rx) = mpsc::channel::<FileMatches>();

    std::thread::scope(|scope| {
        scope.spawn(|| {
            walker.run(|| {
                let tx = tx.clone();
                let compiled = &compiled;
                let counters = &counters;
                let limit_hit = &limit_hit;
                let overrides = &overrides;
                Box::new(move |entry| {
                    if cancel.load(Ordering::Relaxed) || limit_hit.load(Ordering::Relaxed) {
                        return WalkState::Quit;
                    }
                    let Ok(entry) = entry else {
                        return WalkState::Continue;
                    };
                    if !entry.file_type().is_some_and(|t| t.is_file()) {
                        return WalkState::Continue;
                    }
                    let path = entry.path();
                    let found = search_file(
                        root, path, query, compiled, overrides, counters, limit_hit, cancel,
                    );
                    if let Some(found) = found {
                        if tx.send(found).is_err() {
                            return WalkState::Quit;
                        }
                    }
                    WalkState::Continue
                })
            });
            drop(tx);
        });
        let mut files_matched = 0u32;
        for found in rx {
            files_matched += 1;
            sink(found);
        }
        let n = |a: &AtomicUsize| u32::try_from(a.load(Ordering::Relaxed)).unwrap_or(u32::MAX);
        Ok(SearchSummary {
            files_searched: n(&counters.searched),
            files_matched,
            matches: n(&counters.matches).min(u32::try_from(query.max_results).unwrap_or(u32::MAX)),
            truncated: limit_hit.load(Ordering::Relaxed),
            cancelled: cancel.load(Ordering::Relaxed),
            skipped_binary: n(&counters.binary),
            skipped_large: n(&counters.large),
            skipped_unreadable: n(&counters.unreadable),
            elapsed_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
        })
    })
}

#[allow(clippy::too_many_arguments)]
fn search_file(
    root: &Path,
    path: &Path,
    query: &SearchQuery,
    compiled: &CompiledQuery,
    overrides: &HashMap<PathBuf, &str>,
    counters: &Counters,
    limit_hit: &AtomicBool,
    cancel: &AtomicBool,
) -> Option<FileMatches> {
    let (text, stamp) = if let Some(content) = overrides.get(path) {
        ((*content).to_owned(), None)
    } else {
        // Most of a large tree can be binary (build output): decide from the
        // first bytes instead of reading whole files.
        match sniff_binary(path) {
            Ok(true) => {
                counters.binary.fetch_add(1, Ordering::Relaxed);
                return None;
            }
            Ok(false) => {}
            Err(_) => {
                counters.unreadable.fetch_add(1, Ordering::Relaxed);
                return None;
            }
        }
        let opts = ReadOptions {
            max_bytes: query.max_file_bytes,
            force_encoding: None,
        };
        match read_text(path, opts) {
            Ok(doc) => (doc.content, Some(doc.stamp)),
            Err(e) => {
                let counter = match e.kind() {
                    ErrorKind::Binary => &counters.binary,
                    ErrorKind::TooLarge => &counters.large,
                    _ => &counters.unreadable,
                };
                counter.fetch_add(1, Ordering::Relaxed);
                return None;
            }
        }
    };
    counters.searched.fetch_add(1, Ordering::Relaxed);
    let matches = find_matches(
        &text,
        compiled,
        query.max_results,
        counters,
        limit_hit,
        cancel,
    );
    if matches.is_empty() {
        return None;
    }
    let relative = path.strip_prefix(root).unwrap_or(path).to_string_lossy();
    Some(FileMatches {
        path: path.to_string_lossy().into_owned(),
        relative: if cfg!(windows) {
            relative.replace('\\', "/")
        } else {
            relative.into_owned()
        },
        matches,
        stamp,
    })
}

/// True if the start of the file looks binary (the same test the editor
/// applies to the whole file).
fn sniff_binary(path: &Path) -> std::io::Result<bool> {
    use std::io::Read;
    let mut head = [0u8; 8192];
    let mut file = std::fs::File::open(path)?;
    let mut n = 0;
    while n < head.len() {
        match file.read(&mut head[n..])? {
            0 => break,
            k => n += k,
        }
    }
    let head = &head[..n];
    Ok(detect::looks_binary(head, detect::detect_encoding(head)))
}

/// Find every match in `text`, counting them against the shared limit.
fn find_matches(
    text: &str,
    compiled: &CompiledQuery,
    max_results: usize,
    counters: &Counters,
    limit_hit: &AtomicBool,
    cancel: &AtomicBool,
) -> Vec<SearchMatch> {
    let mut out = Vec::new();
    let mut cursor = LineCursor::default();
    for caps in compiled.regex.captures_iter(text) {
        let Some(m) = caps.get(0) else { continue };
        // Empty matches (`^`, `\b`, `a*`) say nothing useful about the
        // workspace and would flood the results.
        if m.is_empty() {
            continue;
        }
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        if counters.matches.fetch_add(1, Ordering::Relaxed) >= max_results {
            limit_hit.store(true, Ordering::Relaxed);
            break;
        }
        let (line, line_start) = cursor.advance(text, m.start());
        let line_end = text[m.start()..]
            .find('\n')
            .map_or(text.len(), |i| m.start() + i);
        let (end_line, end_line_start) = {
            let inner = &text[m.start()..m.end()];
            let breaks = inner.bytes().filter(|&b| b == b'\n').count();
            let start = inner.rfind('\n').map_or(line_start, |i| m.start() + i + 1);
            (line + breaks, start)
        };
        let (preview, preview_start, preview_end) = preview(
            &text[line_start..line_end],
            m.start() - line_start,
            m.end().min(line_end) - line_start,
        );
        out.push(SearchMatch {
            line: to_u32(line),
            col: utf16_len(&text[line_start..m.start()]),
            end_line: to_u32(end_line),
            end_col: utf16_len(&text[end_line_start..m.end()]),
            preview,
            preview_start,
            preview_end,
            replacement: compiled.expand(&caps),
        });
    }
    out
}

/// Tracks the line number while matches are visited in order, so finding
/// positions costs one pass over the text.
#[derive(Default)]
struct LineCursor {
    offset: usize,
    line: usize,
    line_start: usize,
}

impl LineCursor {
    /// Returns the 1-based line number and byte offset of the line holding
    /// `pos`. `pos` must not go backwards.
    fn advance(&mut self, text: &str, pos: usize) -> (usize, usize) {
        let skipped = &text[self.offset..pos];
        let breaks = skipped.bytes().filter(|&b| b == b'\n').count();
        if let Some(i) = skipped.rfind('\n') {
            self.line_start = self.offset + i + 1;
        }
        self.line += breaks;
        self.offset = pos;
        (self.line + 1, self.line_start)
    }
}

/// The preview of `line` around the byte range `start..end`, with the range
/// converted to UTF-16 offsets within the preview.
fn preview(line: &str, start: usize, end: usize) -> (String, u32, u32) {
    let indent = line.len() - line.trim_start().len();
    let mut from = indent.min(start);
    if line[from..start].chars().count() > PREVIEW_LEAD {
        // Keep PREVIEW_LEAD characters before the match.
        from = line[..start]
            .char_indices()
            .rev()
            .nth(PREVIEW_LEAD - 1)
            .map_or(from, |(i, _)| i);
    }
    let to = line[from..]
        .char_indices()
        .nth(PREVIEW_CHARS)
        .map_or(line.len(), |(i, _)| from + i)
        .max(start);
    let text = line[from..to].trim_end();
    let s = utf16_len(&line[from..start]);
    let e = utf16_len(&line[from..end.min(from + text.len()).max(start)]);
    (text.to_owned(), s, e)
}

fn utf16_len(s: &str) -> u32 {
    to_u32(s.encode_utf16().count())
}

fn to_u32(n: usize) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn query(pattern: &str) -> SearchQuery {
        SearchQuery {
            pattern: pattern.into(),
            is_regex: false,
            case_sensitive: false,
            whole_word: false,
            include: vec![],
            exclude: vec![],
            use_ignore_files: true,
            include_hidden: false,
            replacement: None,
            max_results: 1000,
            max_file_bytes: 1 << 20,
        }
    }

    fn run(
        root: &Path,
        q: &SearchQuery,
        ov: &[SearchOverride],
    ) -> (Vec<FileMatches>, SearchSummary) {
        let mut files = Vec::new();
        let summary = search(root, q, ov, &AtomicBool::new(false), |f| files.push(f)).unwrap();
        files.sort_by(|a, b| a.relative.cmp(&b.relative));
        (files, summary)
    }

    fn workspace() -> tempfile::TempDir {
        let d = tempfile::tempdir().unwrap();
        let r = d.path();
        fs::create_dir_all(r.join("src")).unwrap();
        fs::create_dir_all(r.join("target")).unwrap();
        fs::write(r.join(".gitignore"), "target/\n").unwrap();
        fs::write(
            r.join("src/main.rs"),
            "fn main() {\n    let needle = 1;\n}\n",
        )
        .unwrap();
        fs::write(
            r.join("src/lib.ts"),
            "// needle\nconst x = \"néédle needle\";\n",
        )
        .unwrap();
        fs::write(r.join("target/out.rs"), "needle").unwrap();
        fs::write(r.join(".hidden"), "needle").unwrap();
        fs::write(r.join("bin.dat"), b"needle\0\x01\x02").unwrap();
        d
    }

    #[test]
    fn finds_matches_with_editor_positions() {
        let d = workspace();
        let (files, summary) = run(d.path(), &query("needle"), &[]);
        let names: Vec<_> = files.iter().map(|f| f.relative.as_str()).collect();
        assert_eq!(names, ["src/lib.ts", "src/main.rs"]);
        let m = &files[1].matches[0];
        assert_eq!((m.line, m.col, m.end_line, m.end_col), (2, 8, 2, 14));
        assert_eq!(m.preview, "let needle = 1;");
        assert_eq!((m.preview_start, m.preview_end), (4, 10));
        // Second match on a line after a non-ASCII word: UTF-16 columns.
        let ts = &files[0].matches;
        assert_eq!(ts.len(), 2);
        assert_eq!((ts[1].line, ts[1].col), (2, 18));
        assert_eq!(summary.matches, 3);
        assert_eq!(summary.files_matched, 2);
        assert_eq!(summary.skipped_binary, 1);
        assert!(files[1].stamp.is_some());
    }

    #[test]
    fn include_exclude_hidden_and_ignore_files() {
        let d = workspace();
        let mut q = query("needle");
        q.include = vec!["*.rs".into()];
        let (files, _) = run(d.path(), &q, &[]);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].relative, "src/main.rs");

        let mut q = query("needle");
        q.exclude = vec!["src".into()];
        let (files, _) = run(d.path(), &q, &[]);
        assert!(files.is_empty());

        let mut q = query("needle");
        q.use_ignore_files = false;
        q.include_hidden = true;
        let (files, _) = run(d.path(), &q, &[]);
        let names: Vec<_> = files.iter().map(|f| f.relative.as_str()).collect();
        assert_eq!(
            names,
            [".hidden", "src/lib.ts", "src/main.rs", "target/out.rs"]
        );
    }

    #[test]
    fn overrides_replace_file_contents() {
        let d = workspace();
        let path = d.path().join("src/main.rs").to_string_lossy().into_owned();
        let ov = [SearchOverride {
            path,
            content: "no match here".into(),
        }];
        let (files, _) = run(d.path(), &query("needle"), &ov);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].relative, "src/lib.ts");
    }

    #[test]
    fn multiline_regex_and_replacement_preview() {
        let d = workspace();
        let mut q = query(r"\{\n\s+let (\w+)");
        q.is_regex = true;
        q.replacement = Some("{ var $1".into());
        let (files, _) = run(d.path(), &q, &[]);
        let m = &files[0].matches[0];
        assert_eq!((m.line, m.col, m.end_line, m.end_col), (1, 10, 2, 14));
        assert_eq!(m.preview, "fn main() {");
        assert_eq!((m.preview_start, m.preview_end), (10, 11));
        assert_eq!(m.replacement.as_deref(), Some("{ var needle"));
    }

    #[test]
    fn stops_at_the_match_limit_and_when_cancelled() {
        let d = tempfile::tempdir().unwrap();
        for i in 0..20 {
            fs::write(d.path().join(format!("f{i}.txt")), "x x x x x\n").unwrap();
        }
        let mut q = query("x");
        q.max_results = 7;
        let (files, summary) = run(d.path(), &q, &[]);
        assert!(summary.truncated);
        assert_eq!(files.iter().map(|f| f.matches.len()).sum::<usize>(), 7);

        let cancelled = AtomicBool::new(true);
        let summary = search(d.path(), &query("x"), &[], &cancelled, |_| {}).unwrap();
        assert!(summary.cancelled);
        assert_eq!(summary.matches, 0);
    }

    #[test]
    fn long_lines_are_shortened_around_the_match() {
        let line = format!("{}needle{}", "a".repeat(500), "b".repeat(500));
        let (p, s, e) = preview(&line, 500, 506);
        assert_eq!(&p[s as usize..e as usize], "needle");
        assert_eq!(s as usize, PREVIEW_LEAD);
        assert!(p.chars().count() <= PREVIEW_CHARS);
    }

    #[test]
    fn empty_matches_are_skipped() {
        let mut q = query("a*");
        q.is_regex = true;
        let c = CompiledQuery::new(&q).unwrap();
        let m = find_matches(
            "bab",
            &c,
            100,
            &Counters::default(),
            &AtomicBool::new(false),
            &AtomicBool::new(false),
        );
        assert_eq!(m.len(), 1);
    }
}
