//! Start-up timing log, in the same format as the Tauri app's
//! (`docs/PERFORMANCE.md`): `SARAS_PERF=1` writes to stderr,
//! `SARAS_PERF=<file>` appends to a file. Lines hold the process id, a mark
//! name from a fixed set and milliseconds since `main`; never paths or
//! contents.

use std::io::Write;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Instant;

static START: OnceLock<(Instant, Option<Sink>)> = OnceLock::new();

enum Sink {
    Stderr,
    File(PathBuf),
}

#[derive(Clone, Copy, Debug)]
pub enum Mark {
    /// `main` entered (always 0).
    Main,
    /// The platform application is running.
    AppReady,
    /// The window and its root view exist.
    WindowOpen,
    /// The first frame of the workbench was drawn.
    FirstPaint,
    /// Files named on the command line are open and their text drawn.
    FilesPainted,
}

impl Mark {
    fn name(self) -> &'static str {
        match self {
            Mark::Main => "main",
            Mark::AppReady => "app-ready",
            Mark::WindowOpen => "window-open",
            Mark::FirstPaint => "first-paint",
            Mark::FilesPainted => "files-painted",
        }
    }
}

pub fn init() {
    START.get_or_init(|| {
        let sink = std::env::var_os("SARAS_PERF").and_then(|v| {
            if v.is_empty() || v == "0" {
                None
            } else if v == "1" {
                Some(Sink::Stderr)
            } else {
                Some(Sink::File(PathBuf::from(v)))
            }
        });
        (Instant::now(), sink)
    });
    mark(Mark::Main);
}

pub fn mark(mark: Mark) {
    let Some((start, Some(sink))) = START.get() else {
        return;
    };
    let line = format!(
        "saras-perf pid={} mark={} ms={:.1}\n",
        std::process::id(),
        mark.name(),
        start.elapsed().as_secs_f64() * 1000.0
    );
    match sink {
        Sink::Stderr => {
            let _ = std::io::stderr().write_all(line.as_bytes());
        }
        Sink::File(path) => {
            if let Ok(mut f) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(path)
            {
                let _ = f.write_all(line.as_bytes());
            }
        }
    }
}
