//! Start-up timing log, enabled with `SARAS_PERF`.
//!
//! `SARAS_PERF=1` writes one line per mark to stderr; any other non-empty
//! value is taken as a file to append to (useful on Windows, where release
//! builds have no console). Each line is
//!
//! ```text
//! saras-perf pid=1234 mark=ready ms=412.7
//! ```
//!
//! where `ms` counts from the start of `main`. The log holds mark names and
//! times only: never file paths, file names or document contents. Marks are
//! a fixed set, so the front-end cannot write arbitrary text into it.

use serde::Deserialize;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

enum Sink {
    Stderr,
    File(PathBuf),
}

struct Perf {
    start: Instant,
    sink: Option<Sink>,
    lock: Mutex<()>,
}

static PERF: OnceLock<Perf> = OnceLock::new();

/// Record the process start. Call first thing in `main`.
pub fn init() {
    PERF.get_or_init(|| Perf {
        start: Instant::now(),
        sink: sink_from(std::env::var_os("SARAS_PERF")),
        lock: Mutex::new(()),
    });
    mark(PerfMark::Main);
}

fn sink_from(value: Option<std::ffi::OsString>) -> Option<Sink> {
    let value = value?;
    if value.is_empty() || value == "0" {
        None
    } else if value == "1" {
        Some(Sink::Stderr)
    } else {
        Some(Sink::File(PathBuf::from(value)))
    }
}

pub fn enabled() -> bool {
    PERF.get().is_some_and(|p| p.sink.is_some())
}

/// The points in start-up that are timed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, ts_rs::TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum PerfMark {
    /// `main` entered (the zero point).
    Main,
    /// Native set-up done: database open, command-line paths granted.
    Setup,
    /// The webview started loading the page.
    PageLoadStarted,
    /// The page and its scripts finished loading.
    PageLoadFinished,
    /// The front-end asked for its start-up data (its code is running).
    Bootstrap,
    /// The first React frame was painted.
    FirstPaint,
    /// Session restored and command-line paths opened; ready for input.
    Ready,
    /// Files given on the command line are open and their content painted.
    FilesPainted,
}

impl PerfMark {
    fn name(self) -> &'static str {
        match self {
            PerfMark::Main => "main",
            PerfMark::Setup => "setup",
            PerfMark::PageLoadStarted => "page-load-started",
            PerfMark::PageLoadFinished => "page-load-finished",
            PerfMark::Bootstrap => "bootstrap",
            PerfMark::FirstPaint => "first-paint",
            PerfMark::Ready => "ready",
            PerfMark::FilesPainted => "files-painted",
        }
    }
}

pub fn mark(mark: PerfMark) {
    let Some(perf) = PERF.get() else { return };
    let Some(sink) = &perf.sink else { return };
    let line = format_line(
        std::process::id(),
        mark,
        perf.start.elapsed().as_secs_f64() * 1000.0,
    );
    let _guard = perf.lock.lock();
    match sink {
        Sink::Stderr => {
            let _ = writeln!(std::io::stderr(), "{line}");
        }
        Sink::File(path) => {
            if let Ok(mut f) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(path)
            {
                let _ = writeln!(f, "{line}");
            }
        }
    }
}

fn format_line(pid: u32, mark: PerfMark, ms: f64) -> String {
    format!("saras-perf pid={pid} mark={} ms={ms:.1}", mark.name())
}

/// A mark from the front-end. Only marks it owns are accepted.
#[tauri::command]
pub fn perf_mark(mark: PerfMark) {
    if matches!(
        mark,
        PerfMark::FirstPaint | PerfMark::Ready | PerfMark::FilesPainted
    ) {
        self::mark(mark);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sink_selection() {
        assert!(sink_from(None).is_none());
        assert!(sink_from(Some("".into())).is_none());
        assert!(sink_from(Some("0".into())).is_none());
        assert!(matches!(sink_from(Some("1".into())), Some(Sink::Stderr)));
        assert!(matches!(
            sink_from(Some("/tmp/x.log".into())),
            Some(Sink::File(_))
        ));
    }

    #[test]
    fn line_holds_only_pid_mark_and_time() {
        assert_eq!(
            format_line(42, PerfMark::FilesPainted, 12.345),
            "saras-perf pid=42 mark=files-painted ms=12.3"
        );
    }

    #[test]
    fn front_end_marks_are_a_closed_set() {
        let ok: PerfMark = serde_json::from_str("\"files-painted\"").unwrap();
        assert_eq!(ok, PerfMark::FilesPainted);
        assert!(serde_json::from_str::<PerfMark>("\"/home/me/secret.txt\"").is_err());
    }
}
