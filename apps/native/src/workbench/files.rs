//! Files and tabs: explorer file operations, watching the folder for
//! changes, drag and drop, tab pinning, reordering and bulk closing,
//! reopening closed tabs, and auto save.
//!
//! Every file operation goes through `saras-file-service` (`ops`), which
//! refuses names that are invalid on Windows or Linux and never replaces
//! an existing file. Delete moves to the system trash; there is no
//! permanent delete.

use super::*;
use futures::StreamExt as _;
use gpui_kit::component::input::{Input, InputState};
use gpui_kit::component::menu::{ContextMenuExt as _, PopupMenu};
use saras_file_service::ops;
use saras_workspace::{ChangeBatch, WorkspaceWatcher};

/// Most closed tabs that "Reopen Closed Tab" remembers.
const CLOSED_LIMIT: usize = 30;

pub(super) enum NameKind {
    NewFile(PathBuf),
    NewFolder(PathBuf),
    Rename(PathBuf),
}

pub(super) struct NameDialog {
    kind: NameKind,
    input: Entity<InputState>,
    error: Option<String>,
}

/// A tab being dragged to a new place.
#[derive(Clone)]
pub(super) struct DraggedTab {
    pub ix: usize,
    pub title: SharedString,
}

impl Render for DraggedTab {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme();
        div()
            .px_2()
            .py_1()
            .rounded_sm()
            .bg(theme.popover)
            .border_1()
            .border_color(theme.border)
            .text_sm()
            .child(self.title.clone())
    }
}

/// An explorer entry being dragged onto a folder.
#[derive(Clone)]
pub(super) struct DraggedPath {
    pub path: PathBuf,
    pub name: SharedString,
}

impl Render for DraggedPath {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme();
        div()
            .px_2()
            .py_1()
            .rounded_sm()
            .bg(theme.popover)
            .border_1()
            .border_color(theme.border)
            .text_sm()
            .child(self.name.clone())
    }
}

/// `path` relative to `root`, with `/` separators.
pub(super) fn relative(path: &Path, root: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    Some(
        rel.components()
            .map(|c| c.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/"),
    )
}

/// The path that `path` has after `from` was renamed to `to`, if it was
/// `from` or inside it.
pub(super) fn moved(path: &Path, from: &Path, to: &Path) -> Option<PathBuf> {
    path.strip_prefix(from).ok().map(|rest| {
        if rest.as_os_str().is_empty() {
            to.to_path_buf()
        } else {
            to.join(rest)
        }
    })
}

/// New index of the tab at `from` moved to `to`, keeping pinned tabs
/// before the others.
pub(super) fn clamp_move(pinned: &[bool], from: usize, to: usize) -> usize {
    let n_pinned = pinned.iter().filter(|p| **p).count();
    let to = to.min(pinned.len().saturating_sub(1));
    if pinned[from] {
        to.min(n_pinned.saturating_sub(1))
    } else {
        to.max(n_pinned)
    }
}

impl Explorer {
    /// List the folder again, keeping open folders open.
    pub(super) fn refresh(&mut self) -> Result<(), String> {
        let expanded = self.expanded();
        self.rows = list(&self.root, 0)?;
        self.expand_all(&expanded);
        Ok(())
    }

    /// Open the folders above `path` so that its row shows.
    pub(super) fn reveal(&mut self, path: &Path) -> Option<usize> {
        let mut parents: Vec<PathBuf> = path
            .ancestors()
            .skip(1)
            .take_while(|p| p.starts_with(&self.root) && *p != self.root)
            .map(Path::to_path_buf)
            .collect();
        parents.reverse();
        let mut expanded = self.expanded();
        expanded.extend(parents);
        self.expand_all(&expanded);
        self.selected = Some(path.to_path_buf());
        self.rows.iter().position(|r| r.path == path)
    }

    /// The folder new files go into: the selected folder, the folder of the
    /// selected file, or the root.
    fn target_dir(&self) -> PathBuf {
        match self
            .selected
            .as_ref()
            .and_then(|s| self.rows.iter().find(|r| &r.path == s))
        {
            Some(r) if r.is_dir => r.path.clone(),
            Some(r) => r
                .path
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(|| self.root.clone()),
            None => self.root.clone(),
        }
    }
}

impl Workbench {
    // ---- watching ----

    /// Watch the open folder (started from render, so it follows every way
    /// a folder can be opened).
    pub(super) fn ensure_watcher(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let root = self.explorer.as_ref().map(|e| e.root.clone());
        if self.watcher.as_ref().map(|w| w.root().to_path_buf()) == root {
            return;
        }
        self.watcher = None;
        self._watch_task = None;
        let Some(root) = root else { return };
        let (tx, mut rx) = futures::channel::mpsc::unbounded::<ChangeBatch>();
        match WorkspaceWatcher::start(&root, move |b| {
            let _ = tx.unbounded_send(b);
        }) {
            Ok(w) => {
                self.watcher = Some(w);
                self._watch_task = Some(cx.spawn_in(window, async move |this, cx| {
                    while let Some(batch) = rx.next().await {
                        let gone = this
                            .update_in(cx, |this, window, cx| {
                                this.on_disk_change(batch, window, cx)
                            })
                            .is_err();
                        if gone {
                            break;
                        }
                    }
                }));
            }
            Err(e) => self.flash(format!("Changes on disk are not watched: {e}")),
        }
    }

    fn on_disk_change(&mut self, batch: ChangeBatch, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(e) = &mut self.explorer {
            if let Err(err) = e.refresh() {
                self.flash(format!("Could not list the folder: {err}"));
            }
        }
        let paths: HashSet<PathBuf> = batch.paths.iter().map(PathBuf::from).collect();
        let only = (!batch.rescan).then_some(&paths);
        self.check_docs(only, window, cx);
        cx.notify();
    }

    /// Compare open files with the disk. A clean document whose file
    /// changed is read again; a changed one is marked, and saving it asks
    /// before it overwrites the file. `None` checks every open file.
    pub(super) fn check_docs(
        &mut self,
        only: Option<&HashSet<PathBuf>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let mut reload = Vec::new();
        let mut notes = Vec::new();
        for doc in &mut self.docs {
            let Some(path) = doc.path.clone() else {
                continue;
            };
            if only.is_some_and(|s| !s.contains(&path)) {
                continue;
            }
            let Body::Text(t) = &mut doc.body else {
                continue;
            };
            match saras_file_service::stamp(&path) {
                Ok(stamp) if Some(stamp) == t.stamp => {
                    t.disk_state = DiskState::Same;
                }
                Ok(_) if !t.dirty => reload.push(path),
                Ok(_) => {
                    if t.disk_state != DiskState::Changed {
                        notes.push(format!(
                            "{} changed on disk. Saving asks before it overwrites the file.",
                            doc_name(&path)
                        ));
                    }
                    t.disk_state = DiskState::Changed;
                }
                Err(_) if path.exists() => {}
                Err(_) => {
                    if t.disk_state != DiskState::Deleted {
                        notes.push(format!("{} was deleted on disk.", doc_name(&path)));
                    }
                    t.disk_state = DiskState::Deleted;
                }
            }
        }
        for path in reload {
            self.reload_clean_doc(&path, window, cx);
        }
        if let Some(n) = notes.pop() {
            self.flash(n);
        }
        cx.notify();
    }

    // ---- explorer operations ----

    pub(super) fn explorer_select(&mut self, ix: usize, cx: &mut Context<Self>) {
        if let Some(e) = &mut self.explorer {
            e.selected = e.rows.get(ix).map(|r| r.path.clone());
            cx.notify();
        }
    }

    fn open_name_dialog(
        &mut self,
        kind: NameKind,
        initial: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let initial = initial.to_string();
        let input = cx.new(|cx| InputState::new(window, cx).default_value(initial));
        input.update(cx, |i, cx| i.focus(window, cx));
        self.name_dialog = Some(NameDialog {
            kind,
            input,
            error: None,
        });
        cx.notify();
    }

    pub(super) fn focus_name_dialog(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        match &self.name_dialog {
            Some(d) => {
                let input = d.input.clone();
                input.update(cx, |i, cx| i.focus(window, cx));
                true
            }
            None => false,
        }
    }

    pub(super) fn close_name_dialog(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.name_dialog = None;
        self.focus_active(window, cx);
        cx.notify();
    }

    fn no_folder(&mut self, cx: &mut Context<Self>) -> bool {
        if self.explorer.is_none() {
            self.flash("Open a folder first (Ctrl+K Ctrl+O).".into());
            cx.notify();
            return true;
        }
        false
    }

    pub(super) fn explorer_new_file(
        &mut self,
        _: &ExplorerNewFile,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.no_folder(cx) {
            return;
        }
        let dir = self
            .explorer
            .as_ref()
            .map(Explorer::target_dir)
            .unwrap_or_default();
        self.open_name_dialog(NameKind::NewFile(dir), "", window, cx);
    }

    pub(super) fn explorer_new_folder(
        &mut self,
        _: &ExplorerNewFolder,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.no_folder(cx) {
            return;
        }
        let dir = self
            .explorer
            .as_ref()
            .map(Explorer::target_dir)
            .unwrap_or_default();
        self.open_name_dialog(NameKind::NewFolder(dir), "", window, cx);
    }

    /// The explorer's selection, or else the active file inside the folder.
    fn explorer_target(&self) -> Option<PathBuf> {
        let e = self.explorer.as_ref()?;
        e.selected.clone().or_else(|| {
            self.active
                .and_then(|ix| self.docs[ix].path.clone())
                .filter(|p| p.starts_with(&e.root))
        })
    }

    pub(super) fn explorer_rename(
        &mut self,
        _: &ExplorerRename,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.no_folder(cx) {
            return;
        }
        let Some(path) = self.explorer_target() else {
            self.flash("Select a file or folder in the explorer first.".into());
            cx.notify();
            return;
        };
        if self.explorer.as_ref().is_some_and(|e| e.root == path) {
            self.flash("The open folder itself cannot be renamed here.".into());
            cx.notify();
            return;
        }
        let name = doc_name(&path);
        self.open_name_dialog(NameKind::Rename(path), &name, window, cx);
    }

    pub(super) fn confirm_name(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(dialog) = &self.name_dialog else {
            return;
        };
        let name = dialog.input.read(cx).value().trim().to_string();
        if name.is_empty() {
            return;
        }
        let result = match &dialog.kind {
            NameKind::NewFile(dir) => {
                let path = dir.join(&name);
                ops::create_file(&path).map(|_| (path, true))
            }
            NameKind::NewFolder(dir) => {
                let path = dir.join(&name);
                ops::create_dir(&path).map(|_| (path, false))
            }
            NameKind::Rename(from) => {
                let to = from.parent().map(|p| p.join(&name)).unwrap_or_default();
                if &to == from {
                    self.close_name_dialog(window, cx);
                    return;
                }
                let from = from.clone();
                ops::rename(&from, &to).map(|_| {
                    self.after_move(&from, &to, window, cx);
                    (to, false)
                })
            }
        };
        match result {
            Ok((path, open)) => {
                self.name_dialog = None;
                if let Some(e) = &mut self.explorer {
                    let _ = e.refresh();
                    e.reveal(&path);
                }
                if open {
                    self.open_path(&path, window, cx);
                } else {
                    self.focus_active(window, cx);
                }
            }
            Err(e) => {
                if let Some(d) = &mut self.name_dialog {
                    d.error = Some(e.to_string());
                }
            }
        }
        cx.notify();
    }

    /// Open tabs follow a file or folder that was renamed or moved.
    fn after_move(&mut self, from: &Path, to: &Path, window: &mut Window, cx: &mut Context<Self>) {
        for ix in 0..self.docs.len() {
            let Some(new) = self.docs[ix]
                .path
                .as_deref()
                .and_then(|p| moved(p, from, to))
            else {
                continue;
            };
            self.detach(ix, cx);
            self.docs[ix].path = Some(new.clone());
            if let Body::Text(t) = &mut self.docs[ix].body {
                let language = document::language_for(&new);
                if language != t.language {
                    t.language = language;
                    t.editor.update(cx, |e, cx| e.set_highlighter(language, cx));
                }
            }
            self.attach(ix, window, cx);
        }
        if let Some(e) = &mut self.explorer {
            if let Some(sel) = e.selected.as_deref().and_then(|p| moved(p, from, to)) {
                e.selected = Some(sel);
            }
        }
        self.update_title(window, cx);
        self.persist_session(cx);
    }

    /// Move an explorer entry into `dir` (drag and drop).
    pub(super) fn move_into(
        &mut self,
        from: &Path,
        dir: &Path,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(name) = from.file_name() else { return };
        let to = dir.join(name);
        if to == from || from.parent() == Some(dir) {
            return;
        }
        match ops::rename(from, &to) {
            Ok(()) => {
                self.after_move(from, &to, window, cx);
                if let Some(e) = &mut self.explorer {
                    let _ = e.refresh();
                    e.reveal(&to);
                }
                self.flash(format!("Moved {} to {}", doc_name(&to), dir.display()));
            }
            Err(e) => self.flash(format!("Could not move {}: {e}", doc_name(from))),
        }
        cx.notify();
    }

    pub(super) fn explorer_delete(
        &mut self,
        _: &ExplorerDelete,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.no_folder(cx) {
            return;
        }
        let Some(path) = self.explorer_target() else {
            self.flash("Select a file or folder in the explorer first.".into());
            cx.notify();
            return;
        };
        if self.explorer.as_ref().is_some_and(|e| e.root == path) {
            self.flash("The open folder itself cannot be deleted here.".into());
            cx.notify();
            return;
        }
        let answer = window.prompt(
            PromptLevel::Warning,
            &format!("Move {} to the trash?", doc_name(&path)),
            Some("You can restore it from the trash."),
            &["Move to Trash", "Cancel"],
            cx,
        );
        cx.spawn_in(window, async move |this, cx| {
            if !matches!(answer.await, Ok(0)) {
                return;
            }
            let _ = this.update_in(cx, |this, window, cx| {
                match ops::delete(&path, true) {
                    Ok(()) => {
                        // Clean tabs of deleted files close; changed ones
                        // stay open so nothing typed is lost.
                        let gone: Vec<EntityKey> = (0..this.docs.len())
                            .filter(|&ix| {
                                this.docs[ix]
                                    .path
                                    .as_deref()
                                    .is_some_and(|p| p.starts_with(&path))
                                    && !this.docs[ix].dirty()
                            })
                            .map(|ix| this.doc_key(ix))
                            .collect();
                        for key in gone {
                            if let Some(ix) = this.find_key(&key) {
                                this.remove_doc(ix, window, cx);
                            }
                        }
                        if let Some(e) = &mut this.explorer {
                            e.selected = None;
                            let _ = e.refresh();
                        }
                        this.flash(format!("Moved {} to the trash", doc_name(&path)));
                    }
                    Err(e) => this.flash(format!(
                        "Could not move {} to the trash: {e}",
                        doc_name(&path)
                    )),
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn copy_text(&mut self, text: String, cx: &mut Context<Self>) {
        self.flash(format!("Copied {text}"));
        cx.write_to_clipboard(ClipboardItem::new_string(text));
        cx.notify();
    }

    pub(super) fn explorer_copy_path(
        &mut self,
        _: &ExplorerCopyPath,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let target = self.menu_target_path().or_else(|| self.explorer_target());
        match target {
            Some(p) => self.copy_text(p.display().to_string(), cx),
            None => self.flash("Nothing to copy: select a file first.".into()),
        }
        cx.notify();
    }

    pub(super) fn explorer_copy_relative_path(
        &mut self,
        _: &ExplorerCopyRelativePath,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let target = self.menu_target_path().or_else(|| self.explorer_target());
        let root = self.explorer.as_ref().map(|e| e.root.clone());
        match (target, root) {
            (Some(p), Some(r)) => match relative(&p, &r) {
                Some(rel) => self.copy_text(rel, cx),
                None => self.copy_text(p.display().to_string(), cx),
            },
            (Some(p), None) => self.copy_text(p.display().to_string(), cx),
            _ => self.flash("Nothing to copy: select a file first.".into()),
        }
        cx.notify();
    }

    /// The path of the tab whose menu is open (taken once).
    fn menu_target_path(&mut self) -> Option<PathBuf> {
        let ix = self.menu_tab.take()?;
        self.docs.get(ix)?.path.clone()
    }

    pub(super) fn reveal_active(
        &mut self,
        _: &RevealActiveFile,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let ix = self.menu_tab.take().or(self.active);
        let Some(path) = ix
            .and_then(|ix| self.docs.get(ix))
            .and_then(|d| d.path.clone())
        else {
            return;
        };
        let Some(e) = &mut self.explorer else {
            self.flash("Open a folder first (Ctrl+K Ctrl+O).".into());
            cx.notify();
            return;
        };
        if !path.starts_with(&e.root) {
            self.flash("The file is not in the open folder.".into());
            cx.notify();
            return;
        }
        if let Some(row) = e.reveal(&path) {
            self.explorer_scroll
                .scroll_to_item(row, ScrollStrategy::Center);
        }
        self.show_sidebar = true;
        self.side_panel = SidePanel::Explorer;
        cx.notify();
    }

    /// Files or folders dropped on the window from another program.
    pub(super) fn on_external_drop(
        &mut self,
        paths: &ExternalPaths,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        for p in paths.paths() {
            if p.is_dir() {
                self.open_folder_path(p.clone(), cx);
            } else {
                self.open_path(p, window, cx);
            }
        }
    }

    // ---- tabs ----

    /// The tab a tab command acts on: the one whose menu is open, or the
    /// active one.
    fn command_tab(&mut self) -> Option<usize> {
        self.menu_tab
            .take()
            .or(self.active)
            .filter(|&ix| ix < self.docs.len())
    }

    pub(super) fn move_tab(&mut self, from: usize, to: usize, cx: &mut Context<Self>) {
        if from >= self.docs.len() || to >= self.docs.len() || from == to {
            return;
        }
        let pinned: Vec<bool> = self.docs.iter().map(|d| d.pinned).collect();
        let to = clamp_move(&pinned, from, to);
        let active = self.active.map(|a| self.doc_key(a));
        let doc = self.docs.remove(from);
        self.docs.insert(to, doc);
        self.active = active.and_then(|k| self.find_key(&k));
        self.persist_session(cx);
        cx.notify();
    }

    pub(super) fn tab_pin(&mut self, _: &TabPin, _: &mut Window, cx: &mut Context<Self>) {
        let Some(ix) = self.command_tab() else { return };
        let active = self.active.map(|a| self.doc_key(a));
        let mut doc = self.docs.remove(ix);
        doc.pinned = !doc.pinned;
        let n_pinned = self.docs.iter().filter(|d| d.pinned).count();
        self.docs.insert(n_pinned, doc);
        self.active = active.and_then(|k| self.find_key(&k));
        self.persist_session(cx);
        cx.notify();
    }

    /// Close the tabs at `ixs`. Tabs with unsaved changes stay open (and
    /// are counted), so a bulk close never loses text.
    fn close_tabs(&mut self, ixs: Vec<usize>, window: &mut Window, cx: &mut Context<Self>) {
        let keys: Vec<EntityKey> = ixs.iter().map(|&ix| self.doc_key(ix)).collect();
        let mut kept = 0;
        for key in keys {
            let Some(ix) = self.find_key(&key) else {
                continue;
            };
            if self.docs[ix].dirty() {
                kept += 1;
            } else {
                self.remove_doc(ix, window, cx);
            }
        }
        if kept > 0 {
            self.flash(format!(
                "{kept} tab{} with unsaved changes stayed open.",
                if kept == 1 { "" } else { "s" }
            ));
        }
        cx.notify();
    }

    pub(super) fn tab_close(&mut self, _: &TabClose, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(ix) = self.command_tab() {
            self.request_close(ix, window, cx);
        }
    }

    pub(super) fn tab_close_others(
        &mut self,
        _: &TabCloseOthers,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(keep) = self.command_tab() else {
            return;
        };
        let ixs = (0..self.docs.len())
            .filter(|&ix| ix != keep && !self.docs[ix].pinned)
            .collect();
        self.close_tabs(ixs, window, cx);
    }

    pub(super) fn tab_close_right(
        &mut self,
        _: &TabCloseRight,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(from) = self.command_tab() else {
            return;
        };
        let ixs = (from + 1..self.docs.len())
            .filter(|&ix| !self.docs[ix].pinned)
            .collect();
        self.close_tabs(ixs, window, cx);
    }

    pub(super) fn tab_close_saved(
        &mut self,
        _: &TabCloseSaved,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.menu_tab = None;
        let ixs = (0..self.docs.len())
            .filter(|&ix| !self.docs[ix].pinned && !self.docs[ix].dirty())
            .collect();
        self.close_tabs(ixs, window, cx);
    }

    /// Remember a closing tab's file for "Reopen Closed Tab".
    pub(super) fn remember_closed(&mut self, ix: usize) {
        let doc = &self.docs[ix];
        if matches!(doc.body, Body::Diff(..)) {
            return;
        }
        if let Some(p) = &doc.path {
            self.closed.retain(|c| c != p);
            self.closed.push(p.clone());
            if self.closed.len() > CLOSED_LIMIT {
                self.closed.remove(0);
            }
        }
    }

    pub(super) fn reopen_closed(
        &mut self,
        _: &ReopenClosedTab,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        while let Some(p) = self.closed.pop() {
            let open = self.docs.iter().any(|d| d.path.as_ref() == Some(&p));
            if !open && p.is_file() {
                self.open_path(&p, window, cx);
                return;
            }
        }
        self.flash("No closed tab to reopen.".into());
        cx.notify();
    }

    // ---- auto save ----

    /// After an edit: save the document when typing pauses, if auto save
    /// is "afterDelay".
    pub(super) fn schedule_auto_save(
        &mut self,
        ix: usize,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.settings.auto_save != settings::AutoSave::AfterDelay {
            return;
        }
        let key = self.doc_key(ix);
        let delay = Duration::from_millis(self.settings.auto_save_delay);
        let has_path = self.docs[ix].path.is_some();
        let Body::Text(t) = &mut self.docs[ix].body else {
            return;
        };
        if !t.dirty || !has_path {
            t.auto_save_task = None;
            return;
        }
        t.auto_save_task = Some(cx.spawn_in(window, async move |this, cx| {
            cx.background_executor().timer(delay).await;
            let _ = this.update_in(cx, |this, window, cx| {
                if let Some(ix) = this.find_key(&key) {
                    this.auto_save(ix, window, cx);
                }
            });
        }));
    }

    pub(super) fn auto_save(&mut self, ix: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Some(doc) = self.docs.get(ix) else { return };
        let Some(path) = doc.path.clone() else { return };
        let Body::Text(t) = &doc.body else { return };
        if !t.dirty || t.format.lossy || t.format.read_only {
            return;
        }
        self.write(ix, &path, false, AfterSave::Auto, window, cx);
    }

    /// "onFocusChange": save the tab that is left for another one.
    pub(super) fn auto_save_on_leave(
        &mut self,
        ix: usize,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.settings.auto_save == settings::AutoSave::OnFocusChange {
            self.auto_save(ix, window, cx);
        }
    }

    /// "onFocusChange": save every changed file when the window loses focus
    /// or another tab is chosen.
    pub(super) fn auto_save_all(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.settings.auto_save != settings::AutoSave::OnFocusChange {
            return;
        }
        for ix in 0..self.docs.len() {
            self.auto_save(ix, window, cx);
        }
    }

    // ---- rendering ----

    pub(super) fn render_name_dialog(&mut self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let d = self.name_dialog.as_ref()?;
        let theme = cx.theme();
        let (border, muted, fg, hover, popover, danger) = (
            theme.border,
            theme.muted_foreground,
            theme.foreground,
            theme.list_hover,
            theme.popover,
            theme.danger,
        );
        let root = self
            .explorer
            .as_ref()
            .map(|e| e.root.clone())
            .unwrap_or_default();
        let place = |p: &Path| {
            relative(p, &root)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| ".".into())
        };
        let title = match &d.kind {
            NameKind::NewFile(dir) => format!("New file in {}", place(dir)),
            NameKind::NewFolder(dir) => format!("New folder in {}", place(dir)),
            NameKind::Rename(p) => format!("Rename {}", place(p)),
        };
        let button = |id: &'static str, label: &'static str| {
            div()
                .id(id)
                .px_2()
                .py_0p5()
                .rounded_sm()
                .border_1()
                .border_color(border)
                .hover(|s| s.bg(hover))
                .child(label)
        };
        Some(
            div()
                .absolute()
                .top_0()
                .left_0()
                .size_full()
                .bg(gpui_kit::hsla(0.0, 0.0, 0.0, 0.3))
                .occlude()
                .flex()
                .justify_center()
                .items_start()
                .pt(px(120.0))
                .child(
                    div()
                        .w(px(440.0))
                        .h_auto()
                        .bg(popover)
                        .border_1()
                        .border_color(border)
                        .rounded_md()
                        .p_3()
                        .flex()
                        .flex_col()
                        .gap_2()
                        .child(div().text_color(fg).child(title))
                        .child(
                            div()
                                .on_key_down(cx.listener(|this, ev: &KeyDownEvent, window, cx| {
                                    match ev.keystroke.key.as_str() {
                                        "enter" => this.confirm_name(window, cx),
                                        "escape" => this.close_name_dialog(window, cx),
                                        _ => {}
                                    }
                                }))
                                .child(Input::new(&d.input)),
                        )
                        .when_some(d.error.clone(), |el, e| {
                            el.child(div().text_xs().text_color(danger).child(e))
                        })
                        .when(d.error.is_none(), |el| {
                            el.child(
                                div().text_xs().text_color(muted).child(
                                    "Names that don't work on Windows or Linux are refused.",
                                ),
                            )
                        })
                        .child(
                            div()
                                .flex()
                                .gap_2()
                                .justify_end()
                                .text_xs()
                                .child(button("name-cancel", "Cancel").on_click(cx.listener(
                                    |this, _, window, cx| this.close_name_dialog(window, cx),
                                )))
                                .child(button("name-ok", "OK").text_color(fg).on_click(
                                    cx.listener(|this, _, window, cx| {
                                        this.confirm_name(window, cx)
                                    }),
                                )),
                        ),
                )
                .into_any_element(),
        )
    }

    /// The explorer's right-click menu.
    pub(super) fn explorer_menu(&self, el: Stateful<Div>) -> impl IntoElement {
        let focus = self.focus.clone();
        el.context_menu(move |menu: PopupMenu, _, _| {
            menu.action_context(focus.clone())
                .menu("New File…", Box::new(ExplorerNewFile))
                .menu("New Folder…", Box::new(ExplorerNewFolder))
                .separator()
                .menu("Rename…", Box::new(ExplorerRename))
                .menu("Move to Trash", Box::new(ExplorerDelete))
                .separator()
                .menu("Copy Path", Box::new(ExplorerCopyPath))
                .menu("Copy Relative Path", Box::new(ExplorerCopyRelativePath))
        })
    }

    /// The tab bar's right-click menu.
    pub(super) fn tab_menu(&self, el: Div) -> impl IntoElement {
        let focus = self.focus.clone();
        let pinned = self
            .menu_tab
            .or(self.active)
            .and_then(|ix| self.docs.get(ix))
            .is_some_and(|d| d.pinned);
        el.context_menu(move |menu: PopupMenu, _, _| {
            menu.action_context(focus.clone())
                .menu("Close", Box::new(TabClose))
                .menu("Close Others", Box::new(TabCloseOthers))
                .menu("Close to the Right", Box::new(TabCloseRight))
                .menu("Close Saved", Box::new(TabCloseSaved))
                .separator()
                .menu(if pinned { "Unpin" } else { "Pin" }, Box::new(TabPin))
                .separator()
                .menu("Copy Path", Box::new(ExplorerCopyPath))
                .menu("Copy Relative Path", Box::new(ExplorerCopyRelativePath))
                .menu("Reveal in Explorer", Box::new(RevealActiveFile))
        })
    }
}

fn doc_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.display().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use core::prelude::v1::test;

    #[test]
    fn paths_follow_a_move() {
        let (from, to) = (Path::new("/w/a"), Path::new("/w/b"));
        assert_eq!(
            moved(Path::new("/w/a"), from, to),
            Some(PathBuf::from("/w/b"))
        );
        assert_eq!(
            moved(Path::new("/w/a/x/y.rs"), from, to),
            Some(PathBuf::from("/w/b/x/y.rs"))
        );
        assert_eq!(moved(Path::new("/w/ab"), from, to), None);
        assert_eq!(
            relative(Path::new("/w/a/x/y.rs"), Path::new("/w")).as_deref(),
            Some("a/x/y.rs")
        );
        assert_eq!(relative(Path::new("/z/y.rs"), Path::new("/w")), None);
    }

    #[test]
    fn pinned_tabs_stay_first() {
        let pinned = [true, true, false, false, false];
        assert_eq!(clamp_move(&pinned, 0, 4), 1);
        assert_eq!(clamp_move(&pinned, 4, 0), 2);
        assert_eq!(clamp_move(&pinned, 2, 3), 3);
        assert_eq!(clamp_move(&pinned, 1, 0), 0);
    }
}
