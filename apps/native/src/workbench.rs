//! The main window: file explorer, tabs, editor and status bar.

use crate::document::{self, FileFormat, Opened, SaveError};
use crate::large_view::LargeView;
use crate::perf::{self, Mark};
use gpui_kit::component::input::{Editor, EditorState, InputEvent};
use gpui_kit::component::tab::{Tab, TabBar};
use gpui_kit::component::ActiveTheme as _;
use gpui_kit::prelude::*;
use gpui_kit::*;
use saras_core::{EntryKind, FileStamp};
use std::hash::Hasher;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

actions!(
    saras,
    [
        OpenFile,
        OpenFolder,
        NewFile,
        Save,
        SaveAs,
        CloseTab,
        NextTab,
        PrevTab,
        ToggleExplorer,
        Quit
    ]
);

pub fn bind_keys(cx: &mut App) {
    cx.bind_keys([
        KeyBinding::new("ctrl-o", OpenFile, None),
        KeyBinding::new("ctrl-k ctrl-o", OpenFolder, None),
        KeyBinding::new("ctrl-n", NewFile, None),
        KeyBinding::new("ctrl-s", Save, None),
        KeyBinding::new("ctrl-shift-s", SaveAs, None),
        KeyBinding::new("ctrl-w", CloseTab, None),
        KeyBinding::new("ctrl-tab", NextTab, None),
        KeyBinding::new("ctrl-pagedown", NextTab, None),
        KeyBinding::new("ctrl-shift-tab", PrevTab, None),
        KeyBinding::new("ctrl-pageup", PrevTab, None),
        KeyBinding::new("ctrl-b", ToggleExplorer, None),
        KeyBinding::new("ctrl-q", Quit, None),
    ]);
}

// ---- documents ----

/// Length and hash of the text as last saved, to tell whether an edit
/// returned the buffer to its saved state.
#[derive(Clone, Copy, PartialEq)]
struct Fingerprint {
    len: usize,
    hash: u64,
}

/// The value a file dialog returned. A dialog that could not be shown (on
/// Linux, no desktop portal) is reported in the status bar, not ignored.
fn dialog_result<T, E: std::fmt::Display, C>(
    result: Result<Result<Option<T>, E>, C>,
    this: &WeakEntity<Workbench>,
    cx: &mut AsyncWindowContext,
) -> Option<T> {
    match result {
        Ok(Ok(value)) => value,
        Ok(Err(e)) => {
            let _ = this.update(cx, |this, cx| {
                this.flash(format!("Could not show the file dialog: {e}"));
                cx.notify();
            });
            None
        }
        Err(_) => None,
    }
}

/// Names joined for a prompt detail line, kept short because the fallback
/// prompt does not wrap its text.
fn short_list(names: &[String]) -> String {
    let mut out = String::new();
    for (i, name) in names.iter().enumerate() {
        let sep = if i == 0 { "" } else { ", " };
        if out.chars().count() + sep.len() + name.chars().count() > 34 {
            out.push_str(if i == 0 { "…" } else { ", …" });
            break;
        }
        out.push_str(sep);
        out.push_str(name);
    }
    out
}

fn fingerprint(text: &ropey::Rope) -> Fingerprint {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    for chunk in text.chunks() {
        h.write(chunk.as_bytes());
    }
    Fingerprint {
        len: text.len(),
        hash: h.finish(),
    }
}

struct TextDoc {
    editor: Entity<EditorState>,
    language: &'static str,
    format: FileFormat,
    /// The file's stamp when opened or last saved; `None` if never saved.
    stamp: Option<FileStamp>,
    saved: Fingerprint,
    dirty: bool,
    _changes: Subscription,
}

enum Body {
    Text(TextDoc),
    Large(Entity<LargeView>),
    Error(String),
}

struct Doc {
    path: Option<PathBuf>,
    untitled: usize,
    body: Body,
}

impl Doc {
    fn title(&self) -> String {
        match &self.path {
            Some(p) => p
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| p.display().to_string()),
            None => format!("Untitled-{}", self.untitled),
        }
    }

    fn dirty(&self) -> bool {
        matches!(&self.body, Body::Text(t) if t.dirty)
    }
}

// ---- explorer ----

struct Row {
    path: PathBuf,
    name: SharedString,
    is_dir: bool,
    depth: usize,
    expanded: bool,
    hidden: bool,
}

struct Explorer {
    root: PathBuf,
    rows: Vec<Row>,
}

impl Explorer {
    fn open(root: PathBuf) -> Result<Self, String> {
        let rows = list(&root, 0)?;
        Ok(Self { root, rows })
    }

    fn toggle(&mut self, ix: usize) -> Result<(), String> {
        let Some(row) = self.rows.get(ix) else {
            return Ok(());
        };
        if !row.is_dir {
            return Ok(());
        }
        let depth = row.depth;
        if row.expanded {
            let end = self.rows[ix + 1..]
                .iter()
                .position(|r| r.depth <= depth)
                .map_or(self.rows.len(), |n| ix + 1 + n);
            self.rows.drain(ix + 1..end);
            self.rows[ix].expanded = false;
        } else {
            let children = list(&self.rows[ix].path, depth + 1)?;
            self.rows.splice(ix + 1..ix + 1, children);
            self.rows[ix].expanded = true;
        }
        Ok(())
    }
}

fn list(dir: &Path, depth: usize) -> Result<Vec<Row>, String> {
    let mut entries = saras_file_service::ops::list_dir(dir).map_err(|e| e.to_string())?;
    entries.retain(|e| e.name != ".git");
    Ok(entries
        .into_iter()
        .map(|e| Row {
            is_dir: matches!(e.kind, EntryKind::Directory),
            path: PathBuf::from(&e.path),
            name: e.name.into(),
            depth,
            expanded: false,
            hidden: e.hidden,
        })
        .collect())
}

// ---- workbench ----

pub struct Workbench {
    docs: Vec<Doc>,
    active: Option<usize>,
    explorer: Option<Explorer>,
    show_explorer: bool,
    explorer_scroll: UniformListScrollHandle,
    focus: FocusHandle,
    next_untitled: usize,
    message: Option<(String, Instant)>,
    /// Set once the user chose to close despite unsaved changes.
    allow_close: bool,
    first_paint: bool,
    /// Command-line files still to be painted (for the timing log).
    awaiting_paint: bool,
}

impl Workbench {
    pub fn new(paths: Vec<PathBuf>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let mut this = Self {
            docs: Vec::new(),
            active: None,
            explorer: None,
            show_explorer: true,
            explorer_scroll: UniformListScrollHandle::new(),
            focus: cx.focus_handle(),
            next_untitled: 1,
            message: None,
            allow_close: false,
            first_paint: false,
            awaiting_paint: false,
        };
        let mut opened_file = false;
        for p in paths {
            if p.is_dir() {
                this.open_folder_path(p, cx);
            } else {
                opened_file |= this.open_path(&p, window, cx);
            }
        }
        this.awaiting_paint = opened_file;

        let weak = cx.entity().downgrade();
        window.on_window_should_close(cx, move |window, cx| {
            weak.update(cx, |w, cx| w.should_close(window, cx))
                .unwrap_or(true)
        });
        this.focus_active(window, cx);
        this
    }

    // -- opening --

    /// Open `path` in a tab (or focus its tab). Returns whether a file tab
    /// was opened or focused.
    fn open_path(&mut self, path: &Path, window: &mut Window, cx: &mut Context<Self>) -> bool {
        if let Some(ix) = self
            .docs
            .iter()
            .position(|d| d.path.as_deref() == Some(path))
        {
            self.activate(ix, window, cx);
            return true;
        }
        let body = match document::open(path) {
            Ok(Opened::Text {
                content,
                format,
                stamp,
            }) => {
                let language = document::language_for(path);
                Body::Text(self.text_doc(content, language, format, Some(stamp), window, cx))
            }
            Ok(Opened::Large) => match LargeView::open(path) {
                Ok(opened) => Body::Large(cx.new(|cx| LargeView::new(opened, cx))),
                Err(e) => Body::Error(e),
            },
            Err(e) => Body::Error(e),
        };
        self.docs.push(Doc {
            path: Some(path.to_path_buf()),
            untitled: 0,
            body,
        });
        self.activate(self.docs.len() - 1, window, cx);
        true
    }

    fn text_doc(
        &mut self,
        content: String,
        language: &'static str,
        format: FileFormat,
        stamp: Option<FileStamp>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> TextDoc {
        let editor = cx.new(|cx| {
            EditorState::new(window, cx)
                .language(language)
                .line_number(true)
                .default_value(content)
        });
        let saved = fingerprint(editor.read(cx).text());
        let changes = cx.subscribe_in(
            &editor,
            window,
            |this, editor, ev: &InputEvent, window, cx| {
                if matches!(ev, InputEvent::Change) {
                    this.on_edit(editor, window, cx);
                }
            },
        );
        TextDoc {
            editor,
            language,
            format,
            stamp,
            saved,
            dirty: false,
            _changes: changes,
        }
    }

    fn on_edit(
        &mut self,
        editor: &Entity<EditorState>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let text = editor.read(cx).text();
        for doc in &mut self.docs {
            if let Body::Text(t) = &mut doc.body {
                if &t.editor == editor {
                    // Hashing a big buffer on every keystroke is wasted work while
                    // the length differs from the saved one, so compare that first.
                    t.dirty = text.len() != t.saved.len || fingerprint(text) != t.saved;
                }
            }
        }
        self.update_title(window, cx);
        cx.notify();
    }

    fn open_folder_path(&mut self, path: PathBuf, cx: &mut Context<Self>) {
        match Explorer::open(path) {
            Ok(e) => {
                self.explorer = Some(e);
                self.show_explorer = true;
            }
            Err(e) => self.flash(format!("Could not open the folder: {e}")),
        }
        cx.notify();
    }

    fn open_file(&mut self, _: &OpenFile, window: &mut Window, cx: &mut Context<Self>) {
        let picked = cx.prompt_for_paths(PathPromptOptions {
            files: true,
            directories: false,
            multiple: true,
            prompt: Some("Open".into()),
        });
        cx.spawn_in(window, async move |this, cx| {
            let Some(paths) = dialog_result(picked.await, &this, cx) else {
                return;
            };
            let _ = this.update_in(cx, |this, window, cx| {
                for p in paths {
                    this.open_path(&p, window, cx);
                }
            });
        })
        .detach();
    }

    fn open_folder(&mut self, _: &OpenFolder, window: &mut Window, cx: &mut Context<Self>) {
        let picked = cx.prompt_for_paths(PathPromptOptions {
            files: false,
            directories: true,
            multiple: false,
            prompt: Some("Open Folder".into()),
        });
        cx.spawn_in(window, async move |this, cx| {
            let Some(paths) = dialog_result(picked.await, &this, cx) else {
                return;
            };
            let Some(p) = paths.into_iter().next() else {
                return;
            };
            let _ = this.update(cx, |this, cx| this.open_folder_path(p, cx));
        })
        .detach();
    }

    fn new_file(&mut self, _: &NewFile, window: &mut Window, cx: &mut Context<Self>) {
        let text = self.text_doc(
            String::new(),
            "text",
            FileFormat::default(),
            None,
            window,
            cx,
        );
        let untitled = self.next_untitled;
        self.next_untitled += 1;
        self.docs.push(Doc {
            path: None,
            untitled,
            body: Body::Text(text),
        });
        self.activate(self.docs.len() - 1, window, cx);
    }

    // -- tabs --

    fn activate(&mut self, ix: usize, window: &mut Window, cx: &mut Context<Self>) {
        if ix < self.docs.len() {
            self.active = Some(ix);
            self.focus_active(window, cx);
            self.update_title(window, cx);
            cx.notify();
        }
    }

    fn focus_active(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        match self
            .active
            .and_then(|ix| self.docs.get(ix))
            .map(|d| &d.body)
        {
            Some(Body::Text(t)) => {
                let editor = t.editor.clone();
                editor.update(cx, |e, cx| e.focus(window, cx));
            }
            Some(Body::Large(v)) => {
                let focus = v.read(cx).focus.clone();
                window.focus(&focus, cx);
            }
            _ => window.focus(&self.focus, cx),
        }
    }

    fn next_tab(&mut self, _: &NextTab, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(a) = self.active {
            self.activate((a + 1) % self.docs.len(), window, cx);
        }
    }

    fn prev_tab(&mut self, _: &PrevTab, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(a) = self.active {
            self.activate((a + self.docs.len() - 1) % self.docs.len(), window, cx);
        }
    }

    fn close_tab(&mut self, _: &CloseTab, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(ix) = self.active {
            self.request_close(ix, window, cx);
        }
    }

    /// Close a tab, asking first if it has unsaved changes.
    fn request_close(&mut self, ix: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Some(doc) = self.docs.get(ix) else { return };
        if !doc.dirty() {
            self.remove_doc(ix, window, cx);
            return;
        }
        let message = format!("Save changes to {}?", doc.title());
        let answer = window.prompt(
            PromptLevel::Warning,
            &message,
            Some("Unsaved changes will be lost."),
            &["Save", "Don't Save", "Cancel"],
            cx,
        );
        let target = self.doc_key(ix);
        cx.spawn_in(window, async move |this, cx| {
            let Ok(choice) = answer.await else { return };
            let _ = this.update_in(cx, |this, window, cx| {
                let Some(ix) = this.find_key(target) else {
                    return;
                };
                match choice {
                    0 => this.save_then(ix, false, AfterSave::Close, window, cx),
                    1 => this.remove_doc(ix, window, cx),
                    _ => {}
                }
            });
        })
        .detach();
    }

    fn remove_doc(&mut self, ix: usize, window: &mut Window, cx: &mut Context<Self>) {
        if ix >= self.docs.len() {
            return;
        }
        self.docs.remove(ix);
        self.active = match self.active {
            _ if self.docs.is_empty() => None,
            Some(a) if a > ix => Some(a - 1),
            Some(a) => Some(a.min(self.docs.len() - 1)),
            None => None,
        };
        self.focus_active(window, cx);
        self.update_title(window, cx);
        cx.notify();
    }

    /// A stable key for a document across async gaps (index can change).
    fn doc_key(&self, ix: usize) -> EntityKey {
        match &self.docs[ix].body {
            Body::Text(t) => EntityKey(t.editor.entity_id()),
            Body::Large(v) => EntityKey(v.entity_id()),
            Body::Error(_) => EntityKey(EntityId::from(u64::MAX - ix as u64)),
        }
    }

    fn find_key(&self, key: EntityKey) -> Option<usize> {
        (0..self.docs.len()).find(|&ix| self.doc_key(ix) == key)
    }

    // -- saving --

    fn save(&mut self, _: &Save, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(ix) = self.active {
            self.save_then(ix, false, AfterSave::Nothing, window, cx);
        }
    }

    fn save_as(&mut self, _: &SaveAs, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(ix) = self.active {
            self.save_then(ix, true, AfterSave::Nothing, window, cx);
        }
    }

    /// Save a document (asking for a path if it has none, or if `choose`),
    /// then do `after`. Nothing is closed unless the save succeeded.
    fn save_then(
        &mut self,
        ix: usize,
        choose: bool,
        after: AfterSave,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(doc) = self.docs.get(ix) else { return };
        if !matches!(doc.body, Body::Text(_)) {
            return;
        }
        let key = self.doc_key(ix);
        match (&doc.path, choose) {
            (Some(path), false) => {
                if let Body::Text(t) = &doc.body {
                    if t.format.lossy {
                        self.flash("This file has bytes that aren't valid text; saving it would change them.".into());
                        cx.notify();
                        return;
                    }
                }
                let path = path.clone();
                self.write(ix, &path, false, after, window, cx);
            }
            (current, _) => {
                let dir = current
                    .as_ref()
                    .and_then(|p| p.parent().map(Path::to_path_buf))
                    .or_else(|| self.explorer.as_ref().map(|e| e.root.clone()));
                let dir = dir.unwrap_or_else(|| std::env::current_dir().unwrap_or_default());
                let suggested = current
                    .as_ref()
                    .and_then(|p| p.file_name())
                    .map(|n| n.to_string_lossy().into_owned());
                let picked = cx.prompt_for_new_path(&dir, suggested.as_deref());
                cx.spawn_in(window, async move |this, cx| {
                    let Some(path) = dialog_result(picked.await, &this, cx) else {
                        return;
                    };
                    let _ = this.update_in(cx, |this, window, cx| {
                        if let Some(ix) = this.find_key(key) {
                            // A different file: no conflict check against the old one.
                            if let Body::Text(t) = &mut this.docs[ix].body {
                                t.stamp = None;
                            }
                            this.write(ix, &path, false, after, window, cx);
                        }
                    });
                })
                .detach();
            }
        }
    }

    fn write(
        &mut self,
        ix: usize,
        path: &Path,
        overwrite: bool,
        after: AfterSave,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let key = self.doc_key(ix);
        let Body::Text(t) = &self.docs[ix].body else {
            return;
        };
        let text = t.editor.read(cx).text().clone();
        let content = text.to_string();
        let same_file = self.docs[ix].path.as_deref() == Some(path);
        let expected = if same_file { t.stamp } else { None };
        match document::save(path, &content, &t.format, expected, overwrite) {
            Ok(stamp) => {
                let renamed = !same_file;
                let doc = &mut self.docs[ix];
                doc.path = Some(path.to_path_buf());
                if let Body::Text(t) = &mut doc.body {
                    t.stamp = Some(stamp);
                    t.saved = fingerprint(&text);
                    t.dirty = false;
                    if renamed {
                        let language = document::language_for(path);
                        t.language = language;
                        t.editor.update(cx, |e, cx| e.set_highlighter(language, cx));
                    }
                }
                self.flash(format!("Saved {}", path.display()));
                self.update_title(window, cx);
                if matches!(after, AfterSave::Close) {
                    self.remove_doc(ix, window, cx);
                } else if matches!(after, AfterSave::CloseWindow) {
                    self.continue_closing(window, cx);
                }
                cx.notify();
            }
            Err(SaveError::Conflict) => {
                let answer = window.prompt(
                    PromptLevel::Warning,
                    &format!("{} changed on disk.", self.docs[ix].title()),
                    Some("Overwrite it with your version?"),
                    &["Overwrite", "Cancel"],
                    cx,
                );
                let path = path.to_path_buf();
                cx.spawn_in(window, async move |this, cx| {
                    if let Ok(0) = answer.await {
                        let _ = this.update_in(cx, |this, window, cx| {
                            if let Some(ix) = this.find_key(key) {
                                this.write(ix, &path, true, after, window, cx);
                            }
                        });
                    }
                })
                .detach();
            }
            Err(SaveError::Other(e)) => {
                let answer = window.prompt(
                    PromptLevel::Critical,
                    &format!("Could not save {}", path.display()),
                    Some(&e),
                    &["OK"],
                    cx,
                );
                cx.spawn(async move |_, _| answer.await.ok()).detach();
            }
        }
    }

    // -- closing the window --

    fn should_close(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        if self.allow_close {
            return true;
        }
        let dirty: Vec<String> = self
            .docs
            .iter()
            .filter(|d| d.dirty())
            .map(Doc::title)
            .collect();
        if dirty.is_empty() {
            return true;
        }
        let detail = short_list(&dirty);
        let answer = window.prompt(
            PromptLevel::Warning,
            &format!(
                "Save changes to {} document{} before quitting?",
                dirty.len(),
                if dirty.len() == 1 { "" } else { "s" }
            ),
            Some(&detail),
            &["Save All", "Don't Save", "Cancel"],
            cx,
        );
        cx.spawn_in(window, async move |this, cx| {
            let Ok(choice) = answer.await else { return };
            let _ = this.update_in(cx, |this, window, cx| match choice {
                0 => this.continue_closing(window, cx),
                1 => {
                    this.allow_close = true;
                    window.remove_window();
                }
                _ => {}
            });
        })
        .detach();
        false
    }

    /// Save the next dirty document; close the window once none is left.
    /// Stops (window stays open) if a save is cancelled or fails.
    fn continue_closing(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        match self.docs.iter().position(Doc::dirty) {
            Some(ix) => {
                self.activate(ix, window, cx);
                self.save_then(ix, false, AfterSave::CloseWindow, window, cx);
            }
            None => {
                self.allow_close = true;
                window.remove_window();
            }
        }
    }

    fn quit(&mut self, _: &Quit, window: &mut Window, cx: &mut Context<Self>) {
        if self.should_close(window, cx) {
            window.remove_window();
        }
    }

    // -- misc --

    fn toggle_explorer(&mut self, _: &ToggleExplorer, _: &mut Window, cx: &mut Context<Self>) {
        self.show_explorer = !self.show_explorer;
        cx.notify();
    }

    fn flash(&mut self, msg: String) {
        self.message = Some((msg, Instant::now()));
    }

    fn update_title(&self, window: &mut Window, _cx: &mut Context<Self>) {
        let mut parts = Vec::new();
        if let Some(doc) = self.active.and_then(|ix| self.docs.get(ix)) {
            parts.push(format!(
                "{}{}",
                doc.title(),
                if doc.dirty() { " ●" } else { "" }
            ));
        }
        if let Some(e) = &self.explorer {
            parts.push(
                e.root
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default(),
            );
        }
        parts.push("Saras".into());
        window.set_window_title(&parts.join(" — "));
    }

    fn explorer_click(&mut self, ix: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Some(explorer) = &mut self.explorer else {
            return;
        };
        let Some(row) = explorer.rows.get(ix) else {
            return;
        };
        if row.is_dir {
            if let Err(e) = explorer.toggle(ix) {
                self.flash(e);
            }
            cx.notify();
        } else {
            let path = row.path.clone();
            self.open_path(&path, window, cx);
        }
    }

    // -- rendering --

    fn render_explorer(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme();
        let (border, muted, hover, sidebar) = (
            theme.border,
            theme.muted_foreground,
            theme.list_hover,
            theme.sidebar,
        );
        let header = self.explorer.as_ref().map(|e| {
            e.root
                .file_name()
                .map(|n| n.to_string_lossy().to_uppercase())
                .unwrap_or_default()
        });
        let count = self.explorer.as_ref().map_or(0, |e| e.rows.len());
        let body = if self.explorer.is_some() {
            uniform_list(
                "explorer",
                count,
                cx.processor(move |this, range: std::ops::Range<usize>, _window, cx| {
                    let rows = &this.explorer.as_ref().unwrap().rows;
                    range
                        .filter_map(|ix| rows.get(ix).map(|r| (ix, r)))
                        .map(|(ix, r)| {
                            let marker = if r.is_dir {
                                if r.expanded {
                                    "▾ "
                                } else {
                                    "▸ "
                                }
                            } else {
                                "  "
                            };
                            div()
                                .id(ix)
                                .h(px(22.0))
                                .pl(px(8.0 + r.depth as f32 * 14.0))
                                .flex()
                                .items_center()
                                .whitespace_nowrap()
                                .overflow_hidden()
                                .when(r.hidden, |d| d.text_color(muted))
                                .hover(move |s| s.bg(hover))
                                .on_click(cx.listener(move |this, _, window, cx| {
                                    this.explorer_click(ix, window, cx)
                                }))
                                .child(format!("{marker}{}", r.name))
                        })
                        .collect()
                }),
            )
            .track_scroll(&self.explorer_scroll)
            .flex_1()
            .into_any_element()
        } else {
            div()
                .p_3()
                .text_color(muted)
                .child("No folder open.\nCtrl+K Ctrl+O opens one.")
                .into_any_element()
        };
        div()
            .w(px(260.0))
            .flex_none()
            .flex()
            .flex_col()
            .bg(sidebar)
            .border_r_1()
            .border_color(border)
            .text_size(px(13.0))
            .child(
                div()
                    .h(px(30.0))
                    .px_3()
                    .flex()
                    .items_center()
                    .text_xs()
                    .text_color(muted)
                    .child(header.unwrap_or_else(|| "EXPLORER".into())),
            )
            .child(body)
            .into_any_element()
    }

    fn render_tabs(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let weak = cx.entity().downgrade();
        let tabs = self.docs.iter().enumerate().map(|(ix, d)| {
            let weak = weak.clone();
            let label = format!("{}{}", d.title(), if d.dirty() { " ●" } else { "" });
            Tab::new().label(label).suffix(
                div()
                    .id(("close", ix))
                    .px_1()
                    .text_xs()
                    .child("×")
                    .on_click(move |_, window, cx| {
                        cx.stop_propagation();
                        let _ = weak.update(cx, |this, cx| this.request_close(ix, window, cx));
                    }),
            )
        });
        let weak = cx.entity().downgrade();
        TabBar::new("tabs")
            .selected_index(self.active.unwrap_or(0))
            .on_click(move |ix: &usize, window, cx| {
                let ix = *ix;
                let _ = weak.update(cx, |this, cx| this.activate(ix, window, cx));
            })
            .children(tabs)
            .into_any_element()
    }

    fn render_body(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let muted = cx.theme().muted_foreground;
        match self
            .active
            .and_then(|ix| self.docs.get(ix))
            .map(|d| &d.body)
        {
            Some(Body::Text(t)) => Editor::new(&t.editor)
                .bordered(false)
                // Saving a file decoded with replacement characters would
                // not reproduce its bytes, and an unwritable file can't be
                // saved at all, so neither accepts edits.
                .readonly(t.format.lossy || t.format.read_only)
                .h_full()
                .into_any_element(),
            Some(Body::Large(v)) => v.clone().into_any_element(),
            Some(Body::Error(e)) => div()
                .p_4()
                .child(format!("Could not open this file: {e}"))
                .into_any_element(),
            None => div()
                .size_full()
                .flex()
                .flex_col()
                .items_center()
                .justify_center()
                .gap_2()
                .text_color(muted)
                .child(div().text_xl().child("Saras"))
                .child("Open a file: Ctrl+O    Open a folder: Ctrl+K Ctrl+O    New file: Ctrl+N")
                .into_any_element(),
        }
    }

    fn status_text(&self, cx: &App) -> (String, String) {
        let left = match &self.message {
            Some((m, at)) if at.elapsed() < Duration::from_secs(4) => m.clone(),
            _ => self
                .active
                .and_then(|ix| self.docs.get(ix))
                .and_then(|d| d.path.as_ref())
                .map(|p| p.display().to_string())
                .unwrap_or_default(),
        };
        let right = match self
            .active
            .and_then(|ix| self.docs.get(ix))
            .map(|d| &d.body)
        {
            Some(Body::Text(t)) => {
                let pos = t.editor.read(cx).cursor_position();
                let mut parts = vec![
                    format!("Ln {}, Col {}", pos.line + 1, pos.character + 1),
                    document::encoding_label(&t.format),
                    document::line_ending_label(t.format.line_ending).to_string(),
                    document::language_label(t.language).to_string(),
                ];
                if t.format.mixed_line_endings {
                    parts.insert(2, "mixed line endings".into());
                }
                if t.format.lossy {
                    parts.insert(1, "invalid bytes replaced".into());
                }
                if t.format.read_only {
                    parts.insert(1, "read-only".into());
                }
                parts.join("   ")
            }
            Some(Body::Large(v)) => v.read(cx).status(),
            _ => String::new(),
        };
        (left, right)
    }
}

#[derive(Clone, Copy, PartialEq)]
struct EntityKey(EntityId);

#[derive(Clone, Copy)]
enum AfterSave {
    Nothing,
    Close,
    CloseWindow,
}

impl Render for Workbench {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if !self.first_paint {
            self.first_paint = true;
            window.on_next_frame(|_, _| perf::mark(Mark::FirstPaint));
        }
        if self.awaiting_paint && self.active.is_some() {
            self.awaiting_paint = false;
            // The frame after this one shows the content.
            window.on_next_frame(|_, _| perf::mark(Mark::FilesPainted));
        }
        let (left, right) = self.status_text(cx);
        let explorer = self.show_explorer.then(|| self.render_explorer(cx));
        let tabs = (!self.docs.is_empty()).then(|| self.render_tabs(cx));
        let body = self.render_body(cx);
        let theme = cx.theme();
        div()
            .id("workbench")
            .key_context("Workbench")
            .track_focus(&self.focus)
            .on_action(cx.listener(Self::open_file))
            .on_action(cx.listener(Self::open_folder))
            .on_action(cx.listener(Self::new_file))
            .on_action(cx.listener(Self::save))
            .on_action(cx.listener(Self::save_as))
            .on_action(cx.listener(Self::close_tab))
            .on_action(cx.listener(Self::next_tab))
            .on_action(cx.listener(Self::prev_tab))
            .on_action(cx.listener(Self::toggle_explorer))
            .on_action(cx.listener(Self::quit))
            .size_full()
            .flex()
            .flex_col()
            .bg(theme.background)
            .text_color(theme.foreground)
            .child(
                div().flex_1().min_h_0().flex().children(explorer).child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .children(tabs)
                        .child(div().flex_1().min_h_0().child(body)),
                ),
            )
            .child(
                div()
                    .h(px(24.0))
                    .flex_none()
                    .px_3()
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap_4()
                    .bg(theme.title_bar)
                    .border_t_1()
                    .border_color(theme.border)
                    .text_size(px(12.0))
                    .text_color(theme.muted_foreground)
                    .child(div().overflow_hidden().whitespace_nowrap().child(left))
                    .child(div().flex_none().whitespace_nowrap().child(right)),
            )
    }
}
