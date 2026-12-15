//! Prototype: open a (large) text file in a native GPUI window.
//!
//! The file is read through `saras-large-file`, the same crate Saras's
//! large-file mode uses: a background thread indexes line starts while the
//! first screen is read straight from the start of the file, and only the
//! visible lines are ever read and laid out. Read-only.
//!
//!   saras-gpui-viewer FILE
//!
//! Keys: arrows, Page Up/Down, Ctrl+Home/End. `SARAS_PERF=1` (stderr) or
//! `SARAS_PERF=<file>` logs start-up marks in Saras's format: process id,
//! mark name and milliseconds since `main` only.

use gpui::{
    div, prelude::*, px, rgb, size, uniform_list, App, Bounds, Context, FocusHandle, KeyDownEvent,
    ScrollStrategy, SharedString, TitlebarOptions, UniformListScrollHandle, Window, WindowBounds,
    WindowOptions,
};
use gpui_platform::application;
use saras_large_file::LargeFile;
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

const CHUNK: u64 = 256;
const LINE_HEIGHT: f32 = 18.0;
const FONT_SIZE: f32 = 13.0;
#[cfg(target_os = "windows")]
const MONO: &str = "Consolas";
#[cfg(not(target_os = "windows"))]
const MONO: &str = "DejaVu Sans Mono";

// ---- start-up timing (same line format as Saras's SARAS_PERF log) ----

static START: OnceLock<Instant> = OnceLock::new();

fn mark(name: &str) {
    let Some(start) = START.get() else { return };
    let Some(target) = std::env::var_os("SARAS_PERF").filter(|v| !v.is_empty() && v != "0") else {
        return;
    };
    let line = format!(
        "saras-perf pid={} mark={name} ms={:.1}\n",
        std::process::id(),
        start.elapsed().as_secs_f64() * 1000.0
    );
    if target == "1" {
        let _ = std::io::stderr().write_all(line.as_bytes());
    } else if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(PathBuf::from(target))
    {
        let _ = f.write_all(line.as_bytes());
    }
}

// ---- the view ----

/// Index progress, written by the indexing thread.
#[derive(Default)]
struct Progress {
    lines: AtomicU64,
    done: AtomicBool,
}

struct Viewer {
    file: LargeFile,
    name: String,
    size: u64,
    progress: Arc<Progress>,
    /// Lines shown so far; grows while the index is built.
    total: u64,
    indexing: bool,
    /// Line text by chunk (CHUNK lines each). Only visible chunks are read.
    chunks: HashMap<u64, Vec<SharedString>>,
    scroll: UniformListScrollHandle,
    focus: FocusHandle,
    first_line: usize,
    painted: bool,
    error: Option<String>,
}

impl Viewer {
    fn new(path: &Path, cx: &mut Context<Self>) -> Result<Self, String> {
        let progress = Arc::new(Progress::default());
        let p = progress.clone();
        let file = LargeFile::open(path, move |ev| {
            p.lines.store(ev.lines, Ordering::Relaxed);
            if ev.done {
                p.done.store(true, Ordering::Release);
            }
        })
        .map_err(|e| e.to_string())?;
        let size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
        let mut viewer = Self {
            file,
            name: path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default(),
            size,
            progress,
            total: 0,
            indexing: true,
            chunks: HashMap::new(),
            scroll: UniformListScrollHandle::new(),
            focus: cx.focus_handle(),
            first_line: 0,
            painted: false,
            error: None,
        };
        // The first screen is readable before the index exists.
        viewer.load_chunk(0);
        viewer.total = viewer.chunks.get(&0).map_or(0, |c| c.len() as u64);
        viewer.poll_index(cx);
        Ok(viewer)
    }

    /// Follow the indexer until it finishes, growing the line count.
    fn poll_index(&mut self, cx: &mut Context<Self>) {
        cx.spawn(async move |this, cx| loop {
            cx.background_executor()
                .timer(Duration::from_millis(100))
                .await;
            let Ok(done) = this.update(cx, |v, cx| {
                let done = v.progress.done.load(Ordering::Acquire);
                if let Ok((lines, indexing)) = v.file.total_lines() {
                    v.total = v.total.max(lines);
                    v.indexing = indexing && !done;
                }
                cx.notify();
                !v.indexing
            }) else {
                break;
            };
            if done {
                break;
            }
        })
        .detach();
    }

    fn load_chunk(&mut self, chunk: u64) {
        if self.chunks.contains_key(&chunk) {
            return;
        }
        match self.file.read_lines(chunk * CHUNK, CHUNK) {
            Ok(c) => {
                let lines = c
                    .lines
                    .into_iter()
                    .map(|l| SharedString::from(l.text.replace('\t', "    ")))
                    .collect();
                self.chunks.insert(chunk, lines);
                // Keep memory bounded: drop chunks far from this one.
                if self.chunks.len() > 64 {
                    self.chunks.retain(|k, _| k.abs_diff(chunk) <= 16);
                }
            }
            Err(e) => self.error = Some(e.to_string()),
        }
    }

    fn line(&mut self, ix: u64) -> SharedString {
        let chunk = ix / CHUNK;
        self.load_chunk(chunk);
        self.chunks
            .get(&chunk)
            .and_then(|c| c.get((ix % CHUNK) as usize))
            .cloned()
            .unwrap_or_default()
    }

    fn page(&self, window: &Window) -> usize {
        ((window.viewport_size().height / px(LINE_HEIGHT)) as usize)
            .saturating_sub(3)
            .max(1)
    }

    fn on_key(&mut self, ev: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let last = self.total.saturating_sub(1) as usize;
        let ctrl = ev.keystroke.modifiers.control || ev.keystroke.modifiers.platform;
        let target = match ev.keystroke.key.as_str() {
            "home" if ctrl => 0,
            "end" if ctrl => last,
            "pageup" => self.first_line.saturating_sub(self.page(window)),
            "pagedown" => (self.first_line + self.page(window)).min(last),
            "up" => self.first_line.saturating_sub(1),
            "down" => (self.first_line + 1).min(last),
            _ => return,
        };
        self.first_line = target;
        self.scroll
            .scroll_to_item_strict(target, ScrollStrategy::Top);
        cx.notify();
    }
}

impl Render for Viewer {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if !self.painted && self.total > 0 {
            self.painted = true;
            window.on_next_frame(|_, _| mark("files-painted"));
        }
        let digits = self.total.max(1).to_string().len();
        let gutter = px(digits as f32 * 8.0 + 16.0);
        let status = format!(
            "{}  ·  {:.1} MB  ·  {} lines{}  ·  read-only prototype",
            self.name,
            self.size as f64 / (1024.0 * 1024.0),
            self.total,
            if self.indexing { " (indexing…)" } else { "" }
        );
        let list = uniform_list(
            "lines",
            self.total as usize,
            cx.processor(move |this, range: std::ops::Range<usize>, _window, _cx| {
                this.first_line = range.start;
                range
                    .map(|ix| {
                        let text = this.line(ix as u64);
                        div()
                            .flex()
                            .h(px(LINE_HEIGHT))
                            .whitespace_nowrap()
                            .child(
                                div()
                                    .w(gutter)
                                    .flex_none()
                                    .pr_2()
                                    .text_right()
                                    .text_color(rgb(0x5c6370))
                                    .child(format!("{}", ix + 1)),
                            )
                            .child(div().pl_2().child(text))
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
            .bg(rgb(0x0d1017))
            .text_color(rgb(0xd7dae0))
            .font_family(MONO)
            .text_size(px(FONT_SIZE))
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::on_key))
            .child(list)
            .child(
                div()
                    .flex_none()
                    .h(px(24.0))
                    .px_3()
                    .flex()
                    .items_center()
                    .bg(rgb(0x161b22))
                    .text_color(rgb(0x9da5b4))
                    .text_size(px(12.0))
                    .child(self.error.clone().unwrap_or(status)),
            )
    }
}

fn main() {
    START.get_or_init(Instant::now);
    mark("main");
    let Some(path) = std::env::args_os().nth(1).map(PathBuf::from) else {
        eprintln!("usage: saras-gpui-viewer FILE");
        std::process::exit(2);
    };
    let path = std::fs::canonicalize(&path).unwrap_or(path);

    application().run(move |cx: &mut App| {
        mark("app-ready");
        let title = format!(
            "{} — Saras (GPUI prototype)",
            path.file_name()
                .map(|n| n.to_string_lossy())
                .unwrap_or_default()
        );
        let bounds = Bounds::centered(None, size(px(1360.0), px(860.0)), cx);
        let path = path.clone();
        cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                titlebar: Some(TitlebarOptions {
                    title: Some(title.into()),
                    ..Default::default()
                }),
                ..Default::default()
            },
            move |window, cx| {
                let view = cx.new(|cx| match Viewer::new(&path, cx) {
                    Ok(v) => v,
                    Err(e) => {
                        eprintln!("cannot open {}: {e}", path.display());
                        std::process::exit(1);
                    }
                });
                window.focus(&view.read(cx).focus.clone(), cx);
                mark("window-open");
                view
            },
        )
        .detach_and_log_err(cx);
        cx.on_window_closed(|cx, _| {
            if cx.windows().is_empty() {
                cx.quit();
            }
        })
        .detach();
    });
}
