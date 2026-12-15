//! Read-only view of files too large for the editor (above 32 MiB).
//!
//! Uses `saras-large-file`: a background thread indexes line starts while
//! the first screen is read straight from the start of the file. Only the
//! visible lines are read and laid out, in chunks of 256 lines, at most 64
//! chunks kept.

use gpui_kit::component::ActiveTheme as _;
use gpui_kit::*;
use saras_large_file::LargeFile;
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

const CHUNK: u64 = 256;
const LINE_HEIGHT: f32 = 20.0;

pub struct Opened {
    file: LargeFile,
    size: u64,
    done: Arc<AtomicBool>,
}

pub struct LargeView {
    file: LargeFile,
    size: u64,
    done: Arc<AtomicBool>,
    pub total: u64,
    pub indexing: bool,
    chunks: HashMap<u64, Vec<SharedString>>,
    scroll: UniformListScrollHandle,
    pub focus: FocusHandle,
    first_line: usize,
    error: Option<String>,
}

impl LargeView {
    /// Open the file and start indexing it (no UI needed yet).
    pub fn open(path: &Path) -> Result<Opened, String> {
        let done = Arc::new(AtomicBool::new(false));
        let d = done.clone();
        let file = LargeFile::open(path, move |p| {
            if p.done {
                d.store(true, Ordering::Release);
            }
        })
        .map_err(|e| e.to_string())?;
        let size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
        Ok(Opened { file, size, done })
    }

    pub fn new(opened: Opened, cx: &mut Context<Self>) -> Self {
        let Opened { file, size, done } = opened;
        let mut view = Self {
            file,
            size,
            done,
            total: 0,
            indexing: true,
            chunks: HashMap::new(),
            scroll: UniformListScrollHandle::new(),
            focus: cx.focus_handle(),
            first_line: 0,
            error: None,
        };
        view.load_chunk(0);
        view.total = view.chunks.get(&0).map_or(0, |c| c.len() as u64);
        view.follow_index(cx);
        view
    }

    pub fn status(&self) -> String {
        format!(
            "{} lines{}  ·  {:.1} MB  ·  large file, read-only",
            self.total,
            if self.indexing { " (counting…)" } else { "" },
            self.size as f64 / (1024.0 * 1024.0)
        )
    }

    fn follow_index(&mut self, cx: &mut Context<Self>) {
        cx.spawn(async move |this, cx| loop {
            cx.background_executor()
                .timer(Duration::from_millis(100))
                .await;
            let Ok(finished) = this.update(cx, |v, cx| {
                let done = v.done.load(Ordering::Acquire);
                if let Ok((lines, indexing)) = v.file.total_lines() {
                    v.total = v.total.max(lines);
                    v.indexing = indexing && !done;
                }
                cx.notify();
                !v.indexing
            }) else {
                break;
            };
            if finished {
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

    fn on_key(&mut self, ev: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let last = self.total.saturating_sub(1) as usize;
        let page = ((window.viewport_size().height / px(LINE_HEIGHT)) as usize)
            .saturating_sub(4)
            .max(1);
        let ctrl = ev.keystroke.modifiers.control || ev.keystroke.modifiers.platform;
        let target = match ev.keystroke.key.as_str() {
            "home" if ctrl => 0,
            "end" if ctrl => last,
            "pageup" => self.first_line.saturating_sub(page),
            "pagedown" => (self.first_line + page).min(last),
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

impl Render for LargeView {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if let Some(e) = &self.error {
            return div()
                .p_4()
                .child(format!("Could not read the file: {e}"))
                .into_any_element();
        }
        let theme = cx.theme();
        let (muted, mono) = (theme.muted_foreground, theme.mono_font_family.clone());
        let gutter = px(self.total.max(1).to_string().len() as f32 * 8.5 + 20.0);
        let list = uniform_list(
            "large-lines",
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
                                    .pr_3()
                                    .text_right()
                                    .text_color(muted)
                                    .child((ix + 1).to_string()),
                            )
                            .child(div().pl_2().child(text))
                    })
                    .collect()
            }),
        )
        .track_scroll(&self.scroll)
        .size_full();
        div()
            .size_full()
            .font_family(mono)
            .text_size(px(13.0))
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::on_key))
            .child(list)
            .into_any_element()
    }
}
