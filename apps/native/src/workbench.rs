//! The main window: sidebar (explorer or folder search), tabs, editor,
//! status bar, and the command palette / quick open overlay.

use crate::ai_panel::AiPanel;
use crate::diff_view::DiffView;
use crate::document::{self, FileFormat, Opened, SaveError};
use crate::git_panel::{GitEvent, GitPanel, Remote};
use crate::large_view::LargeView;
use crate::palette::{self, QuickItem, Target};
use crate::perf::{self, Mark};
use crate::search_panel::{OpenMatch, SearchEvent, SearchPanel, SearchRequest, SearchScope};
use crate::session::{self, RecoveryMeta, Session, StateStore, TabState};
use crate::settings::{self, Settings, ThemeChoice};
use gpui_kit::component::command::{Command, CommandItem, CommandState};
use gpui_kit::component::input::{
    Editor, EditorState, GoToDefinition, InputEvent, Position, RopeExt, ShowCompletions, ShowHover,
    TabSize,
};
use gpui_kit::component::tab::{Tab, TabBar};
use gpui_kit::component::{ActiveTheme as _, Disableable as _, IndexPath, Theme, ThemeMode};
use gpui_kit::prelude::*;
use gpui_kit::*;
use saras_core::{EntryKind, FileStamp};
use saras_persistence::RecentKind;
use saras_search::SearchOverride;
use std::collections::{HashMap, HashSet};
use std::hash::Hasher;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

mod ai;
mod git;
mod lsp;
pub use git::BranchItem;
mod files;
mod terminal;
mod views;
use lsp::LspState;
use saras_terminal::TerminalManager;
use terminal::TerminalPanel;
use views::DocView;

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
        ShowExplorer,
        FindInFolder,
        CommandPalette,
        QuickOpen,
        GoToLine,
        OpenSettings,
        ToggleSoftWrap,
        ToggleWhitespace,
        ToggleLineNumbers,
        ThemeDark,
        ThemeLight,
        ThemeSystem,
        Quit,
        ToggleTerminal,
        NewTerminal,
        KillTerminal,
        RunSelectionInTerminal,
        ShowGit,
        GitCommit,
        GitRefresh,
        GitFetch,
        GitPull,
        GitPush,
        GitSwitchBranch,
        LspStart,
        LspStop,
        ShowProblems,
        ShowAi,
        AiNewChat,
        AiStop,
        AiSetKey,
        AiDeleteKey,
        AiAttachSelection,
        AiAttachFile,
        AiAttachProblems,
        AiAttachTerminal,
        AiExplain,
        AiExplainErrors,
        AiGenerate,
        AiRefactor,
        AiOptimise,
        AiDocument,
        AiComments,
        AiTests,
        AiSummarise,
        AiTranslate,
        AiTerminalOutput,
        AiLogs,
        AiConfig,
        AiRegex,
        AiMermaid,
        TogglePreview,
        ExportDiagram,
        NewBoard,
        ToggleBoardSource,
        BoardInsertMermaid,
        BoardZoomFit,
        ExplorerNewFile,
        ExplorerNewFolder,
        ExplorerRename,
        ExplorerDelete,
        ExplorerCopyPath,
        ExplorerCopyRelativePath,
        RevealActiveFile,
        TabClose,
        TabCloseOthers,
        TabCloseRight,
        TabCloseSaved,
        TabPin,
        ReopenClosedTab
    ]
);

/// Ctrl+letter keys that shells use (readline, nano, ...) go to the
/// terminal when it has focus, not to the workbench.
const NOT_TERMINAL: Option<&str> = Some("!Terminal");

pub fn bind_keys(cx: &mut App) {
    cx.bind_keys([
        KeyBinding::new("ctrl-o", OpenFile, NOT_TERMINAL),
        KeyBinding::new("ctrl-k ctrl-o", OpenFolder, NOT_TERMINAL),
        KeyBinding::new("ctrl-n", NewFile, NOT_TERMINAL),
        KeyBinding::new("ctrl-s", Save, NOT_TERMINAL),
        KeyBinding::new("ctrl-shift-s", SaveAs, None),
        KeyBinding::new("ctrl-w", CloseTab, NOT_TERMINAL),
        KeyBinding::new("ctrl-tab", NextTab, None),
        KeyBinding::new("ctrl-pagedown", NextTab, None),
        KeyBinding::new("ctrl-shift-tab", PrevTab, None),
        KeyBinding::new("ctrl-pageup", PrevTab, None),
        KeyBinding::new("ctrl-b", ToggleExplorer, NOT_TERMINAL),
        KeyBinding::new("ctrl-shift-e", ShowExplorer, None),
        KeyBinding::new("ctrl-shift-f", FindInFolder, None),
        KeyBinding::new("ctrl-shift-p", CommandPalette, None),
        KeyBinding::new("f1", CommandPalette, None),
        KeyBinding::new("ctrl-p", QuickOpen, NOT_TERMINAL),
        KeyBinding::new("ctrl-g", GoToLine, NOT_TERMINAL),
        KeyBinding::new("ctrl-,", OpenSettings, None),
        KeyBinding::new("alt-z", ToggleSoftWrap, None),
        KeyBinding::new("ctrl-q", Quit, NOT_TERMINAL),
        KeyBinding::new("ctrl-`", ToggleTerminal, None),
        KeyBinding::new("ctrl-shift-g", ShowGit, None),
        KeyBinding::new("ctrl-shift-m", ShowProblems, None),
        KeyBinding::new("ctrl-shift-a", ShowAi, None),
        KeyBinding::new("ctrl-shift-v", TogglePreview, NOT_TERMINAL),
        KeyBinding::new("ctrl-k v", TogglePreview, NOT_TERMINAL),
        KeyBinding::new("ctrl-shift-b", ToggleBoardSource, NOT_TERMINAL),
        KeyBinding::new("ctrl-shift-t", ReopenClosedTab, NOT_TERMINAL),
        KeyBinding::new("ctrl-k shift-enter", TabPin, NOT_TERMINAL),
        KeyBinding::new("f2", ExplorerRename, Some("Explorer")),
        KeyBinding::new("delete", ExplorerDelete, Some("Explorer")),
        // Language server features in the editor.
        KeyBinding::new("f12", GoToDefinition, Some("Input")),
        KeyBinding::new("ctrl-space", ShowCompletions, Some("Input")),
        KeyBinding::new("ctrl-k ctrl-i", ShowHover, Some("Input")),
        KeyBinding::new("ctrl-shift-`", NewTerminal, None),
        // Some keyboard layouts report the shifted key instead.
        KeyBinding::new("ctrl-~", NewTerminal, None),
        KeyBinding::new("ctrl-shift-~", NewTerminal, None),
    ]);
}

/// Wait this long after the last edit before backing up unsaved text.
const BACKUP_DELAY: Duration = Duration::from_millis(1500);

// ---- documents ----

/// Length and hash of the text as last saved, to tell whether an edit
/// returned the buffer to its saved state.
#[derive(Clone, Copy, PartialEq)]
struct Fingerprint {
    len: usize,
    hash: u64,
}

impl Fingerprint {
    /// For text restored from a backup: matches nothing, so the document
    /// stays modified until it is saved.
    const UNKNOWN: Fingerprint = Fingerprint {
        len: usize::MAX,
        hash: 0,
    };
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

struct TextDoc {
    editor: Entity<EditorState>,
    language: &'static str,
    format: FileFormat,
    /// The file's stamp when opened or last saved; `None` if never saved.
    stamp: Option<FileStamp>,
    saved: Fingerprint,
    dirty: bool,
    /// Id of this document's backup of unsaved text.
    recovery_id: String,
    /// A backup with `recovery_id` exists in the database.
    backed_up: bool,
    /// Pending backup, started by an edit.
    backup_task: Option<Task<()>>,
    /// The language server that knows this document.
    lsp: Option<lsp::Attached>,
    /// Preview beside the text, or a board in its place.
    view: Option<DocView>,
    /// Whether the tab was checked for a board (done once, when shown).
    view_checked: bool,
    /// How the file on disk compares with what was read or saved.
    disk_state: DiskState,
    /// Pending auto save, started by an edit.
    auto_save_task: Option<Task<()>>,
    _changes: Subscription,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
enum DiskState {
    #[default]
    Same,
    /// Changed by another program while this copy has unsaved changes.
    Changed,
    Deleted,
}

// Few docs are open at once, so the size of the text variant does not matter.
#[allow(clippy::large_enum_variant)]
enum Body {
    Text(TextDoc),
    Large(Entity<LargeView>),
    /// Changes in one file, from the Git panel. Not saved in the session.
    /// The tab has no path of its own, so it is never saved or reloaded.
    Diff(Entity<DiffView>, PathBuf),
    Error(String),
    /// A tab restored from the last session, read when first shown.
    Pending {
        line: u32,
        column: u32,
    },
}

struct Doc {
    path: Option<PathBuf>,
    untitled: usize,
    body: Body,
    /// Pinned tabs stay first and survive "Close Others".
    pinned: bool,
}

impl Doc {
    fn title(&self) -> String {
        if let Body::Diff(_, path) = &self.body {
            let name = path.file_name().map(|n| n.to_string_lossy());
            let name = name.unwrap_or_default();
            return format!("{name} (diff)");
        }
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

    fn text(&self) -> Option<&TextDoc> {
        match &self.body {
            Body::Text(t) => Some(t),
            _ => None,
        }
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
    /// The row file operations act on.
    selected: Option<PathBuf>,
}

impl Explorer {
    fn open(root: PathBuf) -> Result<Self, String> {
        let rows = list(&root, 0)?;
        Ok(Self {
            root,
            rows,
            selected: None,
        })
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

    /// Expand `paths` again (from a saved session), parents first. Folders
    /// that no longer exist are skipped.
    fn expand_all(&mut self, paths: &[PathBuf]) {
        let mut paths: Vec<&PathBuf> = paths.iter().filter(|p| p.starts_with(&self.root)).collect();
        paths.sort_by_key(|p| p.components().count());
        for p in paths {
            if let Some(ix) = self
                .rows
                .iter()
                .position(|r| r.is_dir && !r.expanded && &r.path == p)
            {
                let _ = self.toggle(ix);
            }
        }
    }

    fn expanded(&self) -> Vec<PathBuf> {
        self.rows
            .iter()
            .filter(|r| r.expanded)
            .map(|r| r.path.clone())
            .collect()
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

// ---- overlay ----

enum Overlay {
    Commands(Entity<CommandState>),
    Quick {
        state: Entity<CommandState>,
        items: Vec<QuickItem>,
    },
    Branches {
        state: Entity<CommandState>,
        all: Vec<saras_git::GitBranch>,
        items: Vec<git::BranchItem>,
    },
    Problems {
        state: Entity<CommandState>,
        items: Vec<lsp::Problem>,
    },
}

impl Overlay {
    fn state(&self) -> &Entity<CommandState> {
        match self {
            Overlay::Commands(s)
            | Overlay::Quick { state: s, .. }
            | Overlay::Branches { state: s, .. }
            | Overlay::Problems { state: s, .. } => s,
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum SidePanel {
    Explorer,
    Search,
    Git,
    Ai,
}

// ---- workbench ----

pub struct Workbench {
    docs: Vec<Doc>,
    active: Option<usize>,
    explorer: Option<Explorer>,
    show_sidebar: bool,
    side_panel: SidePanel,
    search: Entity<SearchPanel>,
    explorer_scroll: UniformListScrollHandle,
    overlay: Option<Overlay>,
    /// Files of the open folder for quick open, relative to it.
    file_index: Option<(PathBuf, Arc<Vec<String>>)>,
    _index_task: Option<Task<()>>,
    settings: Settings,
    state: StateStore,
    focus: FocusHandle,
    next_untitled: usize,
    message: Option<(String, Instant)>,
    /// Set once the user chose to close despite unsaved changes.
    allow_close: bool,
    first_paint: bool,
    /// Command-line files still to be painted (for the timing log).
    awaiting_paint: bool,
    terminal: TerminalPanel,
    git: Entity<GitPanel>,
    lsp: LspState,
    ai: Entity<AiPanel>,
    ai_dialog: Option<ai::AiDialog>,
    name_dialog: Option<files::NameDialog>,
    watcher: Option<saras_workspace::WorkspaceWatcher>,
    _watch_task: Option<Task<()>>,
    /// Files of closed tabs, newest last.
    closed: Vec<PathBuf>,
    /// The tab whose right-click menu is open.
    menu_tab: Option<usize>,
    explorer_focus: FocusHandle,
    _subscriptions: Vec<Subscription>,
}

pub struct Startup {
    pub paths: Vec<PathBuf>,
    pub settings: Settings,
    pub settings_error: Option<String>,
    pub state: StateStore,
    pub state_error: Option<String>,
}

impl Workbench {
    pub fn new(startup: Startup, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let search = cx.new(|cx| SearchPanel::new(window, cx));
        let git_store = startup.state.clone();
        let git = cx.new(|cx| GitPanel::new(git_store, window, cx));
        let (lsp, lsp_events) = LspState::new();
        let (ai_panel, ai_sub) = Self::new_ai_panel(startup.state.clone(), window, cx);
        let mut subscriptions = vec![
            cx.subscribe_in(
                &search,
                window,
                |this, _, ev: &SearchEvent, window, cx| match ev {
                    SearchEvent::Open(m) => this.open_match(m.clone(), window, cx),
                },
            ),
            cx.subscribe(&search, |this, _, _: &SearchRequest, cx| {
                this.run_search(cx)
            }),
            cx.subscribe_in(&git, window, |this, _, ev: &GitEvent, window, cx| {
                this.on_git_event(ev, window, cx)
            }),
            cx.observe_window_activation(window, |this, window, cx| {
                if window.is_window_active() {
                    this.check_docs(None, window, cx);
                } else {
                    this.auto_save_all(window, cx);
                }
            }),
            cx.observe_window_appearance(window, |this, window, cx| {
                if this.settings.theme == ThemeChoice::System {
                    this.apply_theme(window, cx);
                }
            }),
        ];
        subscriptions.push(ai_sub);
        subscriptions.shrink_to_fit();
        let mut this = Self {
            docs: Vec::new(),
            active: None,
            explorer: None,
            show_sidebar: true,
            side_panel: SidePanel::Explorer,
            search,
            explorer_scroll: UniformListScrollHandle::new(),
            overlay: None,
            file_index: None,
            _index_task: None,
            settings: startup.settings,
            state: startup.state,
            focus: cx.focus_handle(),
            next_untitled: 1,
            message: None,
            allow_close: false,
            first_paint: false,
            awaiting_paint: false,
            terminal: TerminalPanel::new(),
            git,
            lsp,
            ai: ai_panel,
            ai_dialog: None,
            name_dialog: None,
            watcher: None,
            _watch_task: None,
            closed: Vec::new(),
            menu_tab: None,
            explorer_focus: cx.focus_handle(),
            _subscriptions: subscriptions,
        };
        for e in [startup.settings_error, startup.state_error]
            .into_iter()
            .flatten()
        {
            this.flash(e);
        }
        this.start_lsp_events(lsp_events, window, cx);
        this.configure_ai(cx);

        let cli_folder = startup.paths.iter().any(|p| p.is_dir());
        if this.settings.restore_session {
            if let Some(s) = this.state.session() {
                this.restore(s, !cli_folder, window, cx);
            }
        }
        let mut opened_file = false;
        for p in startup.paths {
            if p.is_dir() {
                this.open_folder_path(p, cx);
            } else {
                opened_file |= this.open_path(&p, window, cx);
            }
        }
        this.awaiting_paint = opened_file;
        if !opened_file {
            if let Some(ix) = this.active {
                this.activate(ix, window, cx);
            }
        }

        let weak = cx.entity().downgrade();
        window.on_window_should_close(cx, move |window, cx| {
            weak.update(cx, |w, cx| w.should_close(window, cx))
                .unwrap_or(true)
        });
        this.focus_active(window, cx);
        this
    }

    // -- session --

    fn restore(
        &mut self,
        s: Session,
        with_folder: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if with_folder {
            if let Some(folder) = s.folder.filter(|f| f.is_dir()) {
                if let Ok(mut e) = Explorer::open(folder) {
                    e.expand_all(&s.expanded);
                    self.explorer = Some(e);
                    self.refresh_index(cx);
                }
            }
            self.show_sidebar = !s.hide_explorer;
        }
        let ids: HashSet<&str> = s
            .tabs
            .iter()
            .filter_map(|t| t.recovery.as_deref())
            .collect();
        let mut recovered: HashMap<String, session::Recovered> =
            self.state.take_recovery(&ids).into_iter().collect();
        let mut restored_changes = 0;
        let mut active = None;
        for (i, tab) in s.tabs.into_iter().enumerate() {
            let rec = tab
                .recovery
                .as_ref()
                .and_then(|id| recovered.remove(id).map(|r| (id.clone(), r)));
            let body = match rec {
                Some((id, rec)) => {
                    restored_changes += 1;
                    let language = document::language_for_name(&rec.meta.language);
                    let mut t = self.text_doc(
                        rec.content,
                        language,
                        rec.meta.format,
                        rec.meta.stamp,
                        window,
                        cx,
                    );
                    t.recovery_id = id;
                    t.backed_up = true;
                    t.saved = Fingerprint::UNKNOWN;
                    t.dirty = true;
                    let pos = Position::new(tab.line, tab.column);
                    t.editor
                        .update(cx, |e, cx| e.set_cursor_position(pos, window, cx));
                    Body::Text(t)
                }
                None => match &tab.path {
                    Some(p) if p.is_file() => Body::Pending {
                        line: tab.line,
                        column: tab.column,
                    },
                    // Missing files and clean untitled tabs aren't restored.
                    _ => continue,
                },
            };
            if s.active == Some(i) {
                active = Some(self.docs.len());
            }
            self.next_untitled = self.next_untitled.max(tab.untitled + 1);
            self.docs.push(Doc {
                path: tab.path,
                untitled: tab.untitled,
                body,
                pinned: tab.pinned,
            });
        }
        self.active = active.or(if self.docs.is_empty() { None } else { Some(0) });
        if restored_changes > 0 {
            self.flash(format!(
                "Restored unsaved changes in {restored_changes} document{}.",
                if restored_changes == 1 { "" } else { "s" }
            ));
        }
    }

    fn session_snapshot(&self, cx: &App) -> Session {
        let mut tabs = Vec::new();
        let mut active = None;
        for (ix, doc) in self.docs.iter().enumerate() {
            let mut tab = match &doc.body {
                Body::Text(t) => {
                    if doc.path.is_none() && !t.dirty {
                        continue;
                    }
                    let pos = t.editor.read(cx).cursor_position();
                    TabState {
                        path: doc.path.clone(),
                        untitled: doc.untitled,
                        recovery: (t.dirty && t.backed_up).then(|| t.recovery_id.clone()),
                        line: pos.line,
                        column: pos.character,
                        pinned: false,
                    }
                }
                Body::Pending { line, column } => TabState {
                    path: doc.path.clone(),
                    line: *line,
                    column: *column,
                    ..Default::default()
                },
                Body::Large(_) => TabState {
                    path: doc.path.clone(),
                    ..Default::default()
                },
                Body::Error(_) | Body::Diff(..) => continue,
            };
            tab.pinned = doc.pinned;
            if self.active == Some(ix) {
                active = Some(tabs.len());
            }
            tabs.push(tab);
        }
        Session {
            folder: self.explorer.as_ref().map(|e| e.root.clone()),
            expanded: self
                .explorer
                .as_ref()
                .map(Explorer::expanded)
                .unwrap_or_default(),
            hide_explorer: !self.show_sidebar,
            tabs,
            active,
        }
    }

    fn persist_session(&mut self, cx: &App) {
        if !self.settings.restore_session {
            return;
        }
        let s = self.session_snapshot(cx);
        if let Err(e) = self.state.save_session(&s) {
            self.flash(format!("Could not save the session: {e}"));
        }
    }

    fn hot_exit(&self) -> bool {
        self.settings.hot_exit && self.settings.restore_session
    }

    /// Back up a document's unsaved text soon (after edits pause).
    fn schedule_backup(&mut self, ix: usize, cx: &mut Context<Self>) {
        if !self.hot_exit() {
            return;
        }
        let key = self.doc_key(ix);
        let Body::Text(t) = &mut self.docs[ix].body else {
            return;
        };
        t.backup_task = Some(cx.spawn(async move |this, cx| {
            cx.background_executor().timer(BACKUP_DELAY).await;
            let _ = this.update(cx, |this, cx| this.backup(key, cx));
        }));
    }

    fn backup(&mut self, key: EntityKey, cx: &mut Context<Self>) {
        let Some(ix) = self.find_key(&key) else {
            return;
        };
        let path = self.docs[ix].path.clone();
        let Body::Text(t) = &mut self.docs[ix].body else {
            return;
        };
        if !t.dirty {
            return;
        }
        let rope = t.editor.read(cx).text().clone();
        let meta = RecoveryMeta {
            format: t.format.clone(),
            stamp: t.stamp,
            language: t.language.to_string(),
        };
        let id = t.recovery_id.clone();
        let state = self.state.clone();
        t.backup_task = Some(cx.spawn(async move |this, cx| {
            let result = cx
                .background_spawn(async move {
                    state.put_recovery(&id, path.as_deref(), rope.to_string(), &meta)
                })
                .await;
            let _ = this.update(cx, |this, cx| {
                match result {
                    Ok(()) => {
                        if let Some(ix) = this.find_key(&key) {
                            if let Body::Text(t) = &mut this.docs[ix].body {
                                t.backed_up = true;
                                if !t.dirty {
                                    // Saved or undone while the backup was written.
                                    this.state.delete_recovery(&t.recovery_id);
                                    t.backed_up = false;
                                }
                            }
                        }
                        this.persist_session(cx);
                    }
                    Err(e) => this.flash(format!("Could not back up unsaved changes: {e}")),
                }
                cx.notify();
            });
        }));
    }

    /// Back up every modified document now (quitting with hot exit).
    fn backup_all_now(&mut self, cx: &mut Context<Self>) -> Result<(), String> {
        for doc in &mut self.docs {
            let path = doc.path.clone();
            let Body::Text(t) = &mut doc.body else {
                continue;
            };
            if !t.dirty {
                continue;
            }
            t.backup_task = None;
            let meta = RecoveryMeta {
                format: t.format.clone(),
                stamp: t.stamp,
                language: t.language.to_string(),
            };
            let content = t.editor.read(cx).text().to_string();
            self.state
                .put_recovery(&t.recovery_id, path.as_deref(), content, &meta)?;
            t.backed_up = true;
        }
        Ok(())
    }

    /// The document no longer has unsaved changes: drop its backup.
    fn discard_backup(&mut self, ix: usize) {
        if let Body::Text(t) = &mut self.docs[ix].body {
            t.backup_task = None;
            if t.backed_up {
                self.state.delete_recovery(&t.recovery_id);
                t.backed_up = false;
            }
        }
    }

    // -- settings --

    fn apply_theme(&self, window: &mut Window, cx: &mut App) {
        let mode = match self.settings.theme {
            ThemeChoice::Dark => ThemeMode::Dark,
            ThemeChoice::Light => ThemeMode::Light,
            ThemeChoice::System => window.appearance().into(),
        };
        if cx.theme().mode != mode {
            Theme::change(mode, Some(window), cx);
        }
    }

    fn apply_settings(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.apply_theme(window, cx);
        let s = self.settings.clone();
        for doc in &self.docs {
            if let Body::Text(t) = &doc.body {
                t.editor
                    .update(cx, |e, cx| configure_editor(e, &s, window, cx));
            }
        }
        cx.notify();
    }

    fn reload_settings(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        match Settings::load(&settings::settings_path()) {
            Ok(s) => {
                self.settings = s;
                self.apply_settings(window, cx);
                self.update_git_folder(cx);
                self.configure_ai(cx);
                self.flash("Settings applied.".into());
            }
            Err(e) => self.flash(format!("Settings not applied: {e}")),
        }
    }

    fn open_settings(&mut self, _: &OpenSettings, window: &mut Window, cx: &mut Context<Self>) {
        let path = settings::settings_path();
        if !path.exists() {
            let created = path
                .parent()
                .map_or(Ok(()), std::fs::create_dir_all)
                .and_then(|_| {
                    use std::io::Write;
                    // create_new: never replaces a file that appeared meanwhile.
                    std::fs::OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .open(&path)?
                        .write_all(Settings::default_file_text().as_bytes())
                });
            if let Err(e) = created {
                if e.kind() != std::io::ErrorKind::AlreadyExists {
                    self.flash(format!("Could not create {}: {e}", path.display()));
                    cx.notify();
                    return;
                }
            }
        }
        self.open_path(&path, window, cx);
    }

    /// Change one setting in the settings file (from a palette command).
    fn update_setting(
        &mut self,
        key: &str,
        value: serde_json::Value,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let path = settings::settings_path();
        if self
            .docs
            .iter()
            .any(|d| d.path.as_deref() == Some(path.as_path()) && d.dirty())
        {
            self.flash("The settings file has unsaved changes; save or close it first.".into());
            cx.notify();
            return;
        }
        let mut object = match std::fs::read_to_string(&path) {
            Ok(text) if !text.trim().is_empty() => match serde_json::from_str(&text) {
                Ok(serde_json::Value::Object(m)) => m,
                _ => {
                    self.flash("settings.json isn't valid JSON; fix it first.".into());
                    cx.notify();
                    return;
                }
            },
            Ok(_) => serde_json::Map::new(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => serde_json::Map::new(),
            Err(e) => {
                self.flash(format!("Could not read the settings: {e}"));
                cx.notify();
                return;
            }
        };
        object.insert(key.to_string(), value);
        let mut text = serde_json::to_string_pretty(&object).unwrap_or_default();
        text.push('\n');
        let new = match Settings::parse(&text) {
            Ok(s) => s,
            Err(e) => {
                self.flash(format!("Settings not changed: {e}"));
                cx.notify();
                return;
            }
        };
        let written = path
            .parent()
            .map_or(Ok(()), std::fs::create_dir_all)
            .map_err(|e| e.to_string())
            .and_then(|_| {
                document::save(&path, &text, &FileFormat::default(), None, true).map_err(
                    |e| match e {
                        SaveError::Conflict => "the file changed".to_string(),
                        SaveError::Other(e) => e,
                    },
                )
            });
        match written {
            Ok(_) => {
                self.settings = new;
                self.apply_settings(window, cx);
                self.reload_clean_doc(&path, window, cx);
            }
            Err(e) => self.flash(format!("Could not save the settings: {e}")),
        }
        cx.notify();
    }

    /// Re-read a file that is open without unsaved changes, after Saras
    /// itself changed it on disk.
    fn reload_clean_doc(&mut self, path: &Path, window: &mut Window, cx: &mut Context<Self>) {
        let Some(ix) = self
            .docs
            .iter()
            .position(|d| d.path.as_deref() == Some(path))
        else {
            return;
        };
        let Body::Text(t) = &mut self.docs[ix].body else {
            return;
        };
        if t.dirty {
            return;
        }
        if let Ok(Opened::Text {
            content,
            format,
            stamp,
        }) = document::open(path)
        {
            t.format = format;
            t.stamp = Some(stamp);
            // `set_value` emits no change event, so the document stays clean.
            t.editor
                .update(cx, |e, cx| e.set_value(content, window, cx));
            t.saved = fingerprint(t.editor.read(cx).text());
            t.disk_state = DiskState::Same;
            self.reload_view(ix, cx);
        }
    }

    fn set_flag(
        &mut self,
        key: &str,
        get: fn(&Settings) -> bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let value = !get(&self.settings);
        self.update_setting(key, value.into(), window, cx);
    }

    fn toggle_soft_wrap(
        &mut self,
        _: &ToggleSoftWrap,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.set_flag("softWrap", |s| s.soft_wrap, window, cx);
    }

    fn toggle_whitespace(
        &mut self,
        _: &ToggleWhitespace,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.set_flag("showWhitespace", |s| s.show_whitespace, window, cx);
    }

    fn toggle_line_numbers(
        &mut self,
        _: &ToggleLineNumbers,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.set_flag("lineNumbers", |s| s.line_numbers, window, cx);
    }

    fn theme_dark(&mut self, _: &ThemeDark, window: &mut Window, cx: &mut Context<Self>) {
        self.update_setting("theme", "dark".into(), window, cx);
    }

    fn theme_light(&mut self, _: &ThemeLight, window: &mut Window, cx: &mut Context<Self>) {
        self.update_setting("theme", "light".into(), window, cx);
    }

    fn theme_system(&mut self, _: &ThemeSystem, window: &mut Window, cx: &mut Context<Self>) {
        self.update_setting("theme", "system".into(), window, cx);
    }

    // -- opening --

    fn load_body(
        &mut self,
        path: &Path,
        line: u32,
        column: u32,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Body {
        match document::open(path) {
            Ok(Opened::Text {
                content,
                format,
                stamp,
            }) => {
                let language = document::language_for(path);
                let t = self.text_doc(content, language, format, Some(stamp), window, cx);
                if line > 0 || column > 0 {
                    let pos = Position::new(line, column);
                    t.editor
                        .update(cx, |e, cx| e.set_cursor_position(pos, window, cx));
                }
                Body::Text(t)
            }
            Ok(Opened::Large) => match LargeView::open(path) {
                Ok(opened) => Body::Large(cx.new(|cx| LargeView::new(opened, cx))),
                Err(e) => Body::Error(e),
            },
            Err(e) => Body::Error(e),
        }
    }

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
        let body = self.load_body(path, 0, 0, window, cx);
        if !matches!(body, Body::Error(_)) {
            self.state.touch_recent(path, RecentKind::File);
        }
        self.docs.push(Doc {
            path: Some(path.to_path_buf()),
            untitled: 0,
            body,
            pinned: false,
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
        let settings = self.settings.clone();
        let editor = cx.new(|cx| {
            EditorState::new(window, cx)
                .language(language)
                .searchable(true)
                .line_number(settings.line_numbers)
                .soft_wrap(settings.soft_wrap)
                .show_whitespaces(settings.show_whitespace)
                .tab_size(TabSize {
                    tab_size: settings.tab_size,
                    hard_tabs: settings.hard_tabs,
                })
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
            recovery_id: session::new_recovery_id(),
            backed_up: false,
            backup_task: None,
            lsp: None,
            view: None,
            view_checked: false,
            disk_state: DiskState::Same,
            auto_save_task: None,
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
        let Some(ix) = self
            .docs
            .iter()
            .position(|d| matches!(&d.body, Body::Text(t) if &t.editor == editor))
        else {
            return;
        };
        let Body::Text(t) = &mut self.docs[ix].body else {
            return;
        };
        // Hashing a big buffer on every keystroke is wasted work while the
        // length differs from the saved one, so compare that first.
        let was_dirty = t.dirty;
        t.dirty = text.len() != t.saved.len || fingerprint(text) != t.saved;
        if t.dirty {
            self.schedule_backup(ix, cx);
        } else {
            self.discard_backup(ix);
        }
        if was_dirty != self.docs[ix].dirty() {
            self.persist_session(cx);
        }
        self.lsp_edited(ix, cx);
        self.schedule_auto_save(ix, window, cx);
        self.update_title(window, cx);
        cx.notify();
    }

    fn open_folder_path(&mut self, path: PathBuf, cx: &mut Context<Self>) {
        match Explorer::open(path.clone()) {
            Ok(e) => {
                self.explorer = Some(e);
                self.show_sidebar = true;
                self.state.touch_recent(&path, RecentKind::Folder);
                self.file_index = None;
                self.refresh_index(cx);
                self.update_git_folder(cx);
                self.persist_session(cx);
            }
            Err(e) => self.flash(format!("Could not open the folder: {e}")),
        }
        cx.notify();
    }

    /// Re-list the folder's files for quick open, in the background.
    fn refresh_index(&mut self, cx: &mut Context<Self>) {
        let Some(root) = self.explorer.as_ref().map(|e| e.root.clone()) else {
            return;
        };
        let hidden = self.settings.include_hidden_files;
        let task_root = root.clone();
        let work =
            cx.background_spawn(
                async move { saras_workspace::list_files(&task_root, hidden, 200_000) },
            );
        self._index_task = Some(cx.spawn(async move |this, cx| {
            let result = work.await;
            let _ = this.update(cx, |this, cx| {
                if this.explorer.as_ref().map(|e| &e.root) != Some(&root) {
                    return;
                }
                match result {
                    Ok(index) => {
                        this.file_index = Some((root, Arc::new(index.files)));
                        this.refresh_quick_items(cx);
                    }
                    Err(e) => this.flash(format!("Could not list the folder's files: {e}")),
                }
            });
        }));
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
            pinned: false,
        });
        self.activate(self.docs.len() - 1, window, cx);
    }

    // -- tabs --

    fn activate(&mut self, ix: usize, window: &mut Window, cx: &mut Context<Self>) {
        if ix >= self.docs.len() {
            return;
        }
        if let Body::Pending { line, column } = self.docs[ix].body {
            let path = self.docs[ix].path.clone().unwrap_or_default();
            self.docs[ix].body = self.load_body(&path, line, column, window, cx);
        }
        if let Some(prev) = self.active.filter(|&a| a != ix) {
            self.auto_save_on_leave(prev, window, cx);
        }
        self.active = Some(ix);
        self.ensure_view(ix, window, cx);
        self.attach(ix, window, cx);
        self.focus_active(window, cx);
        self.update_title(window, cx);
        self.persist_session(cx);
        cx.notify();
    }

    fn focus_active(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        // An open AI dialog keeps the keyboard, so that a key typed into
        // it can never go into a document.
        if self.focus_ai_dialog(window, cx) || self.focus_name_dialog(window, cx) {
            return;
        }
        match self
            .active
            .and_then(|ix| self.docs.get(ix))
            .map(|d| &d.body)
        {
            Some(Body::Text(t)) => match self.board_focus(t, cx) {
                Some(focus) => window.focus(&focus, cx),
                None => {
                    let editor = t.editor.clone();
                    editor.update(cx, |e, cx| e.focus(window, cx));
                }
            },
            Some(Body::Large(v)) => {
                let focus = v.read(cx).focus.clone();
                window.focus(&focus, cx);
            }
            Some(Body::Diff(v, _)) => {
                let focus = v.read(cx).focus.clone();
                window.focus(&focus, cx);
            }
            _ => window.focus(&self.focus, cx),
        }
    }

    fn active_text(&self) -> Option<&TextDoc> {
        self.active
            .and_then(|ix| self.docs.get(ix))
            .and_then(Doc::text)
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
                let Some(ix) = this.find_key(&target) else {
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
        self.discard_backup(ix);
        self.detach(ix, cx);
        self.remember_closed(ix);
        self.docs.remove(ix);
        self.active = match self.active {
            _ if self.docs.is_empty() => None,
            Some(a) if a > ix => Some(a - 1),
            Some(a) => Some(a.min(self.docs.len() - 1)),
            None => None,
        };
        if let Some(a) = self.active {
            // Loads the next tab if it was restored but not shown yet.
            self.activate(a, window, cx);
        } else {
            self.focus_active(window, cx);
            self.update_title(window, cx);
            self.persist_session(cx);
        }
        cx.notify();
    }

    /// A stable key for a document across async gaps (index can change).
    fn doc_key(&self, ix: usize) -> EntityKey {
        match &self.docs[ix].body {
            Body::Text(t) => EntityKey::Entity(t.editor.entity_id()),
            Body::Large(v) => EntityKey::Entity(v.entity_id()),
            Body::Diff(v, _) => EntityKey::Entity(v.entity_id()),
            Body::Error(_) | Body::Pending { .. } => EntityKey::Path(self.docs[ix].path.clone()),
        }
    }

    fn find_key(&self, key: &EntityKey) -> Option<usize> {
        (0..self.docs.len()).find(|&ix| &self.doc_key(ix) == key)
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
                    .map(|n| n.to_string_lossy().into_owned())
                    .or_else(|| self.untitled_name(ix));
                let picked = cx.prompt_for_new_path(&dir, suggested.as_deref());
                cx.spawn_in(window, async move |this, cx| {
                    let Some(path) = dialog_result(picked.await, &this, cx) else {
                        return;
                    };
                    let _ = this.update_in(cx, |this, window, cx| {
                        if let Some(ix) = this.find_key(&key) {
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
                    t.disk_state = DiskState::Same;
                    if renamed {
                        let language = document::language_for(path);
                        t.language = language;
                        t.editor.update(cx, |e, cx| e.set_highlighter(language, cx));
                    }
                }
                self.discard_backup(ix);
                if renamed {
                    // The server may be another one, for another language.
                    self.detach(ix, cx);
                    self.attach(ix, window, cx);
                } else {
                    self.lsp_saved(ix, cx);
                }
                self.state.touch_recent(path, RecentKind::File);
                if !matches!(after, AfterSave::Auto) {
                    self.flash(format!("Saved {}", path.display()));
                }
                self.git.update(cx, |g, cx| g.refresh(cx));
                self.update_title(window, cx);
                self.persist_session(cx);
                if path == settings::settings_path() {
                    self.reload_settings(window, cx);
                }
                if matches!(after, AfterSave::Close) {
                    self.remove_doc(ix, window, cx);
                } else if matches!(after, AfterSave::CloseWindow) {
                    self.continue_closing(window, cx);
                }
                cx.notify();
            }
            Err(SaveError::Conflict) if matches!(after, AfterSave::Auto) => {
                self.flash(format!(
                    "Auto save skipped: {} changed on disk. Save to choose what to keep.",
                    self.docs[ix].title()
                ));
                if let Body::Text(t) = &mut self.docs[ix].body {
                    t.disk_state = DiskState::Changed;
                }
                cx.notify();
            }
            Err(SaveError::Other(e)) if matches!(after, AfterSave::Auto) => {
                self.flash(format!("Auto save failed for {}: {e}", path.display()));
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
                            if let Some(ix) = this.find_key(&key) {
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
            self.persist_session(cx);
            self.kill_children();
            return true;
        }
        if self.hot_exit() {
            // Keep the unsaved text for the next start instead of asking.
            match self.backup_all_now(cx) {
                Ok(()) => {
                    self.persist_session(cx);
                    self.kill_children();
                    return true;
                }
                Err(e) => self.flash(format!("Could not keep unsaved changes: {e}")),
            }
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
                    for ix in 0..this.docs.len() {
                        if this.docs[ix].dirty() {
                            this.discard_backup(ix);
                            if let Body::Text(t) = &mut this.docs[ix].body {
                                t.dirty = false;
                            }
                        }
                    }
                    this.persist_session(cx);
                    this.kill_children();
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
                self.persist_session(cx);
                self.kill_children();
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

    // -- sidebar and search --

    fn toggle_explorer(&mut self, _: &ToggleExplorer, window: &mut Window, cx: &mut Context<Self>) {
        self.show_sidebar = !self.show_sidebar;
        if !self.show_sidebar {
            self.focus_active(window, cx);
        }
        self.persist_session(cx);
        cx.notify();
    }

    fn show_explorer(&mut self, _: &ShowExplorer, _: &mut Window, cx: &mut Context<Self>) {
        self.show_sidebar = true;
        self.side_panel = SidePanel::Explorer;
        self.persist_session(cx);
        cx.notify();
    }

    fn find_in_folder(&mut self, _: &FindInFolder, window: &mut Window, cx: &mut Context<Self>) {
        self.show_sidebar = true;
        self.side_panel = SidePanel::Search;
        // Start from the editor's selection when it's a short single line.
        let selected = self
            .active_text()
            .map(|t| t.editor.read(cx).selected_value().to_string())
            .filter(|s| !s.is_empty() && !s.contains('\n') && s.chars().count() <= 200);
        self.search.update(cx, |s, cx| {
            if let Some(text) = &selected {
                s.set_query(text, window, cx);
            }
            s.focus(window, cx);
        });
        cx.notify();
    }

    fn run_search(&mut self, cx: &mut Context<Self>) {
        let Some(root) = self.explorer.as_ref().map(|e| e.root.clone()) else {
            self.flash("Open a folder to search in it.".into());
            cx.notify();
            return;
        };
        // Search unsaved documents as they are in the editor.
        let overrides = self
            .docs
            .iter()
            .filter(|d| d.dirty())
            .filter_map(|d| {
                let path = d.path.as_ref()?;
                Some(SearchOverride {
                    path: path.display().to_string(),
                    content: d.text()?.editor.read(cx).text().to_string(),
                })
            })
            .collect();
        let scope = SearchScope {
            root,
            overrides,
            include_hidden: self.settings.include_hidden_files,
            max_results: self.settings.search_max_results,
        };
        self.search.update(cx, |s, cx| s.run(scope, cx));
    }

    fn open_match(&mut self, m: OpenMatch, window: &mut Window, cx: &mut Context<Self>) {
        self.open_path(&m.path, window, cx);
        let Some(t) = self.active_text() else { return };
        if self.docs[self.active.unwrap_or(0)].path.as_deref() != Some(m.path.as_path()) {
            return;
        }
        let editor = t.editor.clone();
        editor.update(cx, |e, cx| {
            let text = e.text().clone();
            let range = utf16_match_range(&text, &m);
            let pos = text.offset_to_position(range.start);
            e.set_cursor_position(pos, window, cx);
            e.set_selected_range(range, cx);
        });
    }

    fn go_to_line(&mut self, line: u32, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(t) = self.active_text() {
            let editor = t.editor.clone();
            editor.update(cx, |e, cx| {
                e.set_cursor_position(Position::new(line.saturating_sub(1), 0), window, cx)
            });
        }
    }

    // -- palette and quick open --

    fn command_palette(&mut self, _: &CommandPalette, window: &mut Window, cx: &mut Context<Self>) {
        let state = cx.new(|cx| CommandState::new(window, cx));
        state.update(cx, |s, cx| s.focus(window, cx));
        self.overlay = Some(Overlay::Commands(state));
        cx.notify();
    }

    fn quick_open(&mut self, _: &QuickOpen, window: &mut Window, cx: &mut Context<Self>) {
        self.open_quick("", window, cx);
    }

    fn go_to_line_action(&mut self, _: &GoToLine, window: &mut Window, cx: &mut Context<Self>) {
        self.open_quick(":", window, cx);
    }

    fn open_quick(&mut self, query: &str, window: &mut Window, cx: &mut Context<Self>) {
        let state = cx.new(|cx| CommandState::new(window, cx));
        let query = query.to_string();
        state.update(cx, |s, cx| {
            if !query.is_empty() {
                s.set_query(query.clone(), window, cx);
            }
            s.focus(window, cx);
        });
        let items = self.quick_items(&query, cx);
        self.overlay = Some(Overlay::Quick { state, items });
        // Pick up files added since the folder was opened.
        self.refresh_index(cx);
        cx.notify();
    }

    fn quick_items(&self, query: &str, cx: &App) -> Vec<QuickItem> {
        let root = self.explorer.as_ref().map(|e| e.root.as_path());
        let files: &[String] = match (&self.file_index, root) {
            (Some((r, files)), Some(root)) if r == root => files,
            _ => &[],
        };
        // Open tabs (most useful first: not the active one), then recent files.
        let mut others: Vec<PathBuf> = self
            .docs
            .iter()
            .enumerate()
            .filter(|(ix, _)| Some(*ix) != self.active)
            .filter_map(|(_, d)| d.path.clone())
            .collect();
        others.extend(
            self.state
                .recent(RecentKind::File, 50)
                .into_iter()
                .filter(|p| p.is_file()),
        );
        let lines = self
            .active_text()
            .map(|t| t.editor.read(cx).text().lines_len());
        palette::quick_items(query, root, files, &others, lines)
    }

    fn refresh_quick_items(&mut self, cx: &mut Context<Self>) {
        let Some(Overlay::Quick { state, .. }) = &self.overlay else {
            return;
        };
        let query = state.read(cx).query(cx).to_string();
        let new_items = self.quick_items(&query, cx);
        if let Some(Overlay::Quick { items, .. }) = &mut self.overlay {
            *items = new_items;
        }
        cx.notify();
    }

    fn close_overlay(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.overlay.take().is_some() {
            self.focus_active(window, cx);
            cx.notify();
        }
    }

    /// An item was chosen in the overlay identified by `id`.
    fn overlay_confirmed(
        &mut self,
        id: EntityId,
        row: usize,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(overlay) = &self.overlay else { return };
        if overlay.state().entity_id() != id {
            // The chosen command already opened another overlay.
            return;
        }
        match overlay {
            Overlay::Commands(_) => {
                let cmds = palette::commands(self.settings.ai_enabled);
                self.close_overlay(window, cx);
                if let Some(cmd) = cmds
                    .get(row)
                    .filter(|c| matches!(c.target, Target::Editor(_)))
                {
                    // Editor commands go to the editor, which needs focus.
                    if let Some(t) = self.active_text() {
                        let handle = t.editor.read(cx).focus_handle(cx);
                        handle.dispatch_action(&*(cmd.action)(), window, cx);
                    }
                }
            }
            Overlay::Problems { items, .. } => {
                let item = items.get(row).cloned();
                self.close_overlay(window, cx);
                if let Some(p) = item {
                    self.open_problem(p, window, cx);
                }
            }
            Overlay::Branches { items, .. } => {
                let item = items.get(row).cloned();
                self.close_overlay(window, cx);
                if let Some(item) = item {
                    self.git.update(cx, |g, cx| g.switch_branch(item, cx));
                }
            }
            Overlay::Quick { items, .. } => match items.get(row).cloned() {
                Some(QuickItem::File { path, .. }) => {
                    self.close_overlay(window, cx);
                    self.open_path(&path, window, cx);
                }
                Some(QuickItem::Line(n)) => {
                    self.close_overlay(window, cx);
                    self.go_to_line(n, window, cx);
                }
                _ => {}
            },
        }
    }

    fn render_overlay(&mut self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let overlay = self.overlay.as_ref()?;
        let state = overlay.state().clone();
        let id = state.entity_id();
        let weak = cx.entity().downgrade();
        let on_confirm = {
            let weak = weak.clone();
            move |ix: IndexPath, window: &mut Window, cx: &mut App| {
                let _ = weak.update(cx, |this, cx| {
                    this.overlay_confirmed(id, ix.row, window, cx)
                });
            }
        };
        let on_cancel = {
            let weak = weak.clone();
            move |window: &mut Window, cx: &mut App| {
                let _ = weak.update(cx, |this, cx| this.close_overlay(window, cx));
            }
        };
        let command = match overlay {
            Overlay::Commands(_) => Command::new(&state)
                .items(
                    palette::commands(self.settings.ai_enabled)
                        .into_iter()
                        .map(|c| {
                            let item = CommandItem::new().label(c.label);
                            match c.target {
                                Target::Workbench => item.action((c.action)()),
                                Target::Editor(hint) => {
                                    let label = c.label;
                                    item.disabled(self.active_text().is_none()).child(
                                        move |_, cx| {
                                            let muted = cx.theme().muted_foreground;
                                            div()
                                                .w_full()
                                                .flex()
                                                .justify_between()
                                                .child(label)
                                                .child(
                                                    div().text_xs().text_color(muted).child(hint),
                                                )
                                        },
                                    )
                                }
                            }
                        }),
                )
                .placeholder("Type a command"),
            Overlay::Quick { items, .. } => {
                let weak = weak.clone();
                Command::new(&state)
                    .filterable(false)
                    .highlight_matches(false)
                    .items(items.iter().map(quick_row))
                    .placeholder("Go to file (type : to go to a line)")
                    .on_query(move |_, _, cx| {
                        let _ = weak.update(cx, |this, cx| this.refresh_quick_items(cx));
                    })
            }
            Overlay::Problems { items, .. } => {
                let root = self.explorer.as_ref().map(|e| e.root.clone());
                Command::new(&state)
                    .items(items.iter().map(|p| lsp::problem_row(p, root.as_deref())))
                    .placeholder("Filter problems")
            }
            Overlay::Branches { items, .. } => {
                let weak = weak.clone();
                Command::new(&state)
                    .filterable(false)
                    .highlight_matches(false)
                    .items(items.iter().map(git::branch_row))
                    .placeholder("Switch to a branch, or type a new branch name")
                    .on_query(move |_, _, cx| {
                        let _ = weak.update(cx, |this, cx| this.refresh_branch_items(cx));
                    })
            }
        }
        .max_h(px(420.0))
        .on_confirm(on_confirm)
        .on_cancel(on_cancel);
        let theme = cx.theme();
        Some(
            div()
                .absolute()
                .top_0()
                .left_0()
                .size_full()
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(|this, _, window, cx| this.close_overlay(window, cx)),
                )
                .child(
                    div()
                        .absolute()
                        .top(px(48.0))
                        .left_0()
                        .right_0()
                        .flex()
                        .justify_center()
                        .child(
                            div()
                                .w(px(620.0))
                                .occlude()
                                .bg(theme.popover)
                                .border_1()
                                .border_color(theme.border)
                                .rounded_md()
                                .shadow_lg()
                                .child(command),
                        ),
                )
                .into_any_element(),
        )
    }

    // -- misc --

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
        let (path, is_dir) = (row.path.clone(), row.is_dir);
        explorer.selected = Some(path.clone());
        if is_dir {
            if let Err(e) = explorer.toggle(ix) {
                self.flash(e);
            }
            window.focus(&self.explorer_focus, cx);
            self.persist_session(cx);
            cx.notify();
        } else {
            self.open_path(&path, window, cx);
        }
    }

    // -- rendering --

    fn render_sidebar(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme();
        let (border, muted, fg, sidebar) = (
            theme.border,
            theme.muted_foreground,
            theme.foreground,
            theme.sidebar,
        );
        let header_tab = |id: &'static str, label: String, panel: SidePanel, current: SidePanel| {
            div()
                .id(id)
                .px_1()
                .text_color(if panel == current { fg } else { muted })
                .child(label)
        };
        let explorer_label = self
            .explorer
            .as_ref()
            .and_then(|e| e.root.file_name())
            .map(|n| n.to_string_lossy().to_uppercase())
            .unwrap_or_else(|| "EXPLORER".into());
        let header = div()
            .h(px(30.0))
            .px_2()
            .flex()
            .items_center()
            .gap_2()
            .text_xs()
            .child(
                header_tab(
                    "tab-explorer",
                    explorer_label,
                    SidePanel::Explorer,
                    self.side_panel,
                )
                .on_click(cx.listener(|this, _, _, cx| {
                    this.side_panel = SidePanel::Explorer;
                    cx.notify();
                })),
            )
            .child(
                header_tab(
                    "tab-search",
                    "SEARCH".into(),
                    SidePanel::Search,
                    self.side_panel,
                )
                .on_click(cx.listener(|this, _, window, cx| {
                    this.side_panel = SidePanel::Search;
                    this.search.update(cx, |s, cx| s.focus(window, cx));
                    cx.notify();
                })),
            )
            .child(
                header_tab("tab-git", "GIT".into(), SidePanel::Git, self.side_panel).on_click(
                    cx.listener(|this, _, _, cx| {
                        this.side_panel = SidePanel::Git;
                        this.git.update(cx, |g, cx| g.refresh(cx));
                        cx.notify();
                    }),
                ),
            )
            .when(self.settings.ai_enabled, |d| {
                d.child(
                    header_tab("tab-ai", "AI".into(), SidePanel::Ai, self.side_panel).on_click(
                        cx.listener(|this, _, window, cx| this.show_ai(&ShowAi, window, cx)),
                    ),
                )
            });
        let body = match self.side_panel {
            SidePanel::Explorer => self.render_explorer(cx),
            SidePanel::Search => self.search.clone().into_any_element(),
            SidePanel::Git => self.git.clone().into_any_element(),
            SidePanel::Ai => self.ai.clone().into_any_element(),
        };
        // The chat needs more room than a file list.
        let width = if self.side_panel == SidePanel::Ai {
            400.0
        } else {
            280.0
        };
        div()
            .w(px(width))
            .flex_none()
            .flex()
            .flex_col()
            .bg(sidebar)
            .border_r_1()
            .border_color(border)
            .text_size(px(13.0))
            .child(header)
            .child(div().flex_1().min_h_0().flex().flex_col().child(body))
            .into_any_element()
    }

    fn render_explorer(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme();
        let (muted, hover, selection) =
            (theme.muted_foreground, theme.list_hover, theme.list_active);
        let Some(explorer) = &self.explorer else {
            return div()
                .p_3()
                .text_color(muted)
                .child("No folder open.\nCtrl+K Ctrl+O opens one.\nOr drop a folder on the window.")
                .into_any_element();
        };
        let root = explorer.root.clone();
        let list = uniform_list(
            "explorer",
            explorer.rows.len(),
            cx.processor(move |this, range: std::ops::Range<usize>, _window, cx| {
                let explorer = this.explorer.as_ref().unwrap();
                let rows = &explorer.rows;
                let selected = explorer.selected.clone();
                range
                    .filter_map(|ix| rows.get(ix).map(|r| (ix, r)))
                    .map(|(ix, r)| {
                        let marker = match (r.is_dir, r.expanded) {
                            (true, true) => "▾ ",
                            (true, false) => "▸ ",
                            _ => "  ",
                        };
                        let drag = files::DraggedPath {
                            path: r.path.clone(),
                            name: r.name.clone(),
                        };
                        let dir = r.is_dir.then(|| r.path.clone());
                        div()
                            .id(ix)
                            .h(px(22.0))
                            .pl(px(8.0 + r.depth as f32 * 14.0))
                            .flex()
                            .items_center()
                            .whitespace_nowrap()
                            .overflow_hidden()
                            .when(r.hidden, |d| d.text_color(muted))
                            .when(selected.as_ref() == Some(&r.path), |d| d.bg(selection))
                            .hover(move |s| s.bg(hover))
                            .on_mouse_down(
                                MouseButton::Right,
                                cx.listener(move |this, _, _, cx| this.explorer_select(ix, cx)),
                            )
                            .on_click(cx.listener(move |this, _, window, cx| {
                                this.explorer_click(ix, window, cx)
                            }))
                            .on_drag(drag, |d, _, _, cx| cx.new(|_| d.clone()))
                            .when_some(dir, |el, dir| {
                                el.drag_over::<files::DraggedPath>(move |s, _, _, _| {
                                    s.bg(selection)
                                })
                                .on_drop(cx.listener(
                                    move |this, d: &files::DraggedPath, window, cx| {
                                        this.move_into(&d.path, &dir, window, cx)
                                    },
                                ))
                            })
                            .child(format!("{marker}{}", r.name))
                    })
                    .collect()
            }),
        )
        .track_scroll(&self.explorer_scroll)
        .flex_1();
        let container = div()
            .id("explorer-area")
            .key_context("Explorer")
            .track_focus(&self.explorer_focus)
            .flex()
            .flex_col()
            .flex_1()
            .min_h_0()
            // Dropping on empty space moves to the folder's top level.
            .on_drop(
                cx.listener(move |this, d: &files::DraggedPath, window, cx| {
                    this.move_into(&d.path, &root, window, cx)
                }),
            )
            .child(list);
        self.explorer_menu(container).into_any_element()
    }

    fn render_tabs(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let weak = cx.entity().downgrade();
        let accent = cx.theme().list_active;
        let tabs = self.docs.iter().enumerate().map(|(ix, d)| {
            let weak = weak.clone();
            let title = d.title();
            let label = format!(
                "{}{}{}",
                if d.pinned { "◆ " } else { "" },
                title,
                if d.dirty() { " ●" } else { "" }
            );
            let drag = files::DraggedTab {
                ix,
                title: title.into(),
            };
            let menu_weak = weak.clone();
            let drop_weak = weak.clone();
            Tab::new()
                .label(label)
                .on_mouse_down(MouseButton::Right, move |_, _, cx| {
                    let _ = menu_weak.update(cx, |this, cx| {
                        this.menu_tab = Some(ix);
                        cx.notify();
                    });
                })
                .on_drag(drag, |d, _, _, cx| cx.new(|_| d.clone()))
                .drag_over::<files::DraggedTab>(move |s, _, _, _| s.bg(accent))
                .on_drop(move |d: &files::DraggedTab, _, cx| {
                    let _ = drop_weak.update(cx, |this, cx| this.move_tab(d.ix, ix, cx));
                })
                .suffix(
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
        let bar = TabBar::new("tabs")
            .selected_index(self.active.unwrap_or(0))
            .on_click(move |ix: &usize, window, cx| {
                let ix = *ix;
                let _ = weak.update(cx, |this, cx| this.activate(ix, window, cx));
            })
            .children(tabs);
        self.tab_menu(div().child(bar)).into_any_element()
    }

    fn render_body(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let muted = cx.theme().muted_foreground;
        match self
            .active
            .and_then(|ix| self.docs.get(ix))
            .map(|d| &d.body)
        {
            Some(Body::Text(t)) => self.render_text_body(t),
            Some(Body::Large(v)) => v.clone().into_any_element(),
            Some(Body::Diff(v, _)) => v.clone().into_any_element(),
            Some(Body::Error(e)) => div()
                .p_4()
                .child(format!("Could not open this file: {e}"))
                .into_any_element(),
            Some(Body::Pending { .. }) => div().into_any_element(),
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
                .child("Go to file: Ctrl+P    Commands: Ctrl+Shift+P")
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
            Some(Body::Text(t)) if self.board_status(t, cx).is_some() => {
                self.board_status(t, cx).unwrap_or_default()
            }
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
                match t.disk_state {
                    DiskState::Changed => parts.insert(0, "changed on disk".into()),
                    DiskState::Deleted => parts.insert(0, "deleted on disk".into()),
                    DiskState::Same => {}
                }
                parts.join("   ")
            }
            Some(Body::Large(v)) => v.read(cx).status(),
            Some(Body::Diff(v, _)) => v.read(cx).status(),
            _ => String::new(),
        };
        let mut right = right;
        if let Some(name) = self.active_server_name() {
            let (e, w) = self.active_problem_counts().unwrap_or((0, 0));
            right = format!("✖ {e}  ⚠ {w}   {name}   {right}");
        }
        let right = match self.git.read(cx).branch() {
            Some(b) if right.is_empty() => format!("⎇ {b}"),
            Some(b) => format!("⎇ {b}   {right}"),
            None => right,
        };
        (left, right)
    }
}

/// Apply settings to an existing editor.
fn configure_editor(
    e: &mut EditorState,
    s: &Settings,
    window: &mut Window,
    cx: &mut Context<EditorState>,
) {
    e.set_tab_size(
        TabSize {
            tab_size: s.tab_size,
            hard_tabs: s.hard_tabs,
        },
        cx,
    );
    e.set_soft_wrap(s.soft_wrap, window, cx);
    e.set_show_whitespaces(s.show_whitespace, window, cx);
    e.set_line_number(s.line_numbers, window, cx);
}

/// The byte range of a search match (1-based lines, UTF-16 columns) in
/// `text`, clamped to the text.
fn utf16_match_range(text: &ropey::Rope, m: &OpenMatch) -> std::ops::Range<usize> {
    let offset = |line: u32, col: u32| -> usize {
        let row = line.saturating_sub(1) as usize;
        if row >= text.lines_len() {
            return text.len();
        }
        let start = text.line_start_offset(row);
        let end = text.line_end_offset(row);
        let base = text.offset_to_offset_utf16(start);
        text.offset_utf16_to_offset(base + col as usize)
            .clamp(start, end)
    };
    let a = offset(m.line, m.col);
    let b = offset(m.end_line, m.end_col).max(a);
    a..b
}

fn quick_row(item: &QuickItem) -> CommandItem {
    let label = item.label();
    let row = CommandItem::new().label(label.clone());
    match item {
        QuickItem::File { name, dir, .. } => {
            let (name, dir) = (name.clone(), dir.clone());
            row.child(move |_, cx| {
                let muted = cx.theme().muted_foreground;
                div()
                    .flex()
                    .gap_2()
                    .overflow_hidden()
                    .whitespace_nowrap()
                    .child(name.clone())
                    .child(div().text_color(muted).text_sm().child(dir.clone()))
            })
        }
        QuickItem::Note(_) => row.disabled(true),
        QuickItem::Line(_) => row,
    }
}

#[derive(Clone, PartialEq)]
enum EntityKey {
    Entity(EntityId),
    Path(Option<PathBuf>),
}

#[derive(Clone, Copy)]
enum AfterSave {
    Nothing,
    Close,
    CloseWindow,
    /// Auto save: no prompts; a conflict or error is reported and skipped.
    Auto,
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
        let sidebar = self.show_sidebar.then(|| self.render_sidebar(cx));
        let tabs = (!self.docs.is_empty()).then(|| self.render_tabs(cx));
        let body = self.render_body(cx);
        let overlay = self.render_overlay(cx);
        let ai_dialog = self.render_ai_dialog(cx);
        let name_dialog = self.render_name_dialog(cx);
        self.ensure_watcher(window, cx);
        let terminal = self.render_terminal_panel(cx);
        let theme = cx.theme();
        div()
            .id("workbench")
            .key_context("Workbench")
            .track_focus(&self.focus)
            .on_key_down(cx.listener(|this, ev: &KeyDownEvent, window, cx| {
                if ev.keystroke.key == "escape" && this.ai_dialog.is_some() {
                    this.close_ai_dialog(window, cx);
                }
            }))
            .on_drop(cx.listener(Self::on_external_drop))
            .on_action(cx.listener(Self::explorer_new_file))
            .on_action(cx.listener(Self::explorer_new_folder))
            .on_action(cx.listener(Self::explorer_rename))
            .on_action(cx.listener(Self::explorer_delete))
            .on_action(cx.listener(Self::explorer_copy_path))
            .on_action(cx.listener(Self::explorer_copy_relative_path))
            .on_action(cx.listener(Self::reveal_active))
            .on_action(cx.listener(Self::tab_close))
            .on_action(cx.listener(Self::tab_close_others))
            .on_action(cx.listener(Self::tab_close_right))
            .on_action(cx.listener(Self::tab_close_saved))
            .on_action(cx.listener(Self::tab_pin))
            .on_action(cx.listener(Self::reopen_closed))
            .on_action(cx.listener(Self::open_file))
            .on_action(cx.listener(Self::open_folder))
            .on_action(cx.listener(Self::new_file))
            .on_action(cx.listener(Self::save))
            .on_action(cx.listener(Self::save_as))
            .on_action(cx.listener(Self::close_tab))
            .on_action(cx.listener(Self::next_tab))
            .on_action(cx.listener(Self::prev_tab))
            .on_action(cx.listener(Self::toggle_explorer))
            .on_action(cx.listener(Self::show_explorer))
            .on_action(cx.listener(Self::find_in_folder))
            .on_action(cx.listener(Self::command_palette))
            .on_action(cx.listener(Self::quick_open))
            .on_action(cx.listener(Self::go_to_line_action))
            .on_action(cx.listener(Self::open_settings))
            .on_action(cx.listener(Self::toggle_soft_wrap))
            .on_action(cx.listener(Self::toggle_whitespace))
            .on_action(cx.listener(Self::toggle_line_numbers))
            .on_action(cx.listener(Self::theme_dark))
            .on_action(cx.listener(Self::theme_light))
            .on_action(cx.listener(Self::theme_system))
            .on_action(cx.listener(Self::quit))
            .on_action(cx.listener(Self::toggle_terminal))
            .on_action(cx.listener(Self::new_terminal))
            .on_action(cx.listener(Self::kill_terminal))
            .on_action(cx.listener(Self::run_selection))
            .on_action(cx.listener(Self::show_git))
            .on_action(cx.listener(Self::git_switch_branch))
            .on_action(cx.listener(Self::lsp_start))
            .on_action(cx.listener(Self::lsp_stop))
            .on_action(cx.listener(Self::show_problems))
            .on_action(cx.listener(Self::show_ai))
            .on_action(cx.listener(Self::toggle_preview))
            .on_action(cx.listener(Self::export_diagram))
            .on_action(cx.listener(Self::new_board))
            .on_action(cx.listener(Self::toggle_board_source))
            .on_action(cx.listener(Self::board_insert_mermaid))
            .on_action(cx.listener(Self::board_zoom_fit))
            .on_action(cx.listener(Self::ai_new_chat))
            .on_action(cx.listener(Self::ai_stop))
            .on_action(cx.listener(Self::ai_set_key))
            .on_action(cx.listener(Self::ai_delete_key))
            .on_action(cx.listener(Self::ai_attach_selection))
            .on_action(cx.listener(Self::ai_attach_file))
            .on_action(cx.listener(Self::ai_attach_problems))
            .on_action(cx.listener(Self::ai_attach_terminal))
            .on_action(cx.listener(|t, _: &AiExplain, w, cx| t.ai_action("explain", w, cx)))
            .on_action(
                cx.listener(|t, _: &AiExplainErrors, w, cx| t.ai_action("explainError", w, cx)),
            )
            .on_action(cx.listener(|t, _: &AiGenerate, w, cx| t.ai_action("generate", w, cx)))
            .on_action(cx.listener(|t, _: &AiRefactor, w, cx| t.ai_action("refactor", w, cx)))
            .on_action(cx.listener(|t, _: &AiOptimise, w, cx| t.ai_action("optimise", w, cx)))
            .on_action(cx.listener(|t, _: &AiDocument, w, cx| t.ai_action("document", w, cx)))
            .on_action(cx.listener(|t, _: &AiComments, w, cx| t.ai_action("comments", w, cx)))
            .on_action(cx.listener(|t, _: &AiTests, w, cx| t.ai_action("tests", w, cx)))
            .on_action(cx.listener(|t, _: &AiSummarise, w, cx| t.ai_action("summarise", w, cx)))
            .on_action(cx.listener(|t, _: &AiTranslate, w, cx| t.ai_action("translate", w, cx)))
            .on_action(cx.listener(|t, _: &AiTerminalOutput, w, cx| t.ai_action("terminal", w, cx)))
            .on_action(cx.listener(|t, _: &AiLogs, w, cx| t.ai_action("logs", w, cx)))
            .on_action(cx.listener(|t, _: &AiConfig, w, cx| t.ai_action("config", w, cx)))
            .on_action(cx.listener(|t, _: &AiRegex, w, cx| t.ai_action("regex", w, cx)))
            .on_action(cx.listener(|t, _: &AiMermaid, w, cx| t.ai_action("mermaid", w, cx)))
            .on_action(cx.listener(|this, _: &GitCommit, window, cx| this.git_commit(window, cx)))
            .on_action(
                cx.listener(|this, _: &GitRefresh, _, cx| {
                    this.git.update(cx, |g, cx| g.refresh(cx))
                }),
            )
            .on_action(cx.listener(|this, _: &GitFetch, _, cx| this.git_remote(Remote::Fetch, cx)))
            .on_action(cx.listener(|this, _: &GitPull, _, cx| this.git_remote(Remote::Pull, cx)))
            .on_action(cx.listener(|this, _: &GitPush, _, cx| this.git_remote(Remote::Push, cx)))
            .relative()
            .size_full()
            .flex()
            .flex_col()
            .bg(theme.background)
            .text_color(theme.foreground)
            .child(
                div().flex_1().min_h_0().flex().children(sidebar).child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .children(tabs)
                        .child(div().flex_1().min_h_0().child(body))
                        .children(terminal),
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
            .children(overlay)
            .children(ai_dialog)
            .children(name_dialog)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    // `gpui_kit::*` brings GPUI's own `test` attribute into scope.
    use core::prelude::v1::test;

    fn m(line: u32, col: u32, end_line: u32, end_col: u32) -> OpenMatch {
        OpenMatch {
            path: PathBuf::new(),
            line,
            col,
            end_line,
            end_col,
        }
    }

    #[test]
    fn match_ranges_use_utf16_columns() {
        let text = ropey::Rope::from_str("first\nhé😀llo world\nlast");
        // "llo" starts after h(1) é(1) 😀(2) = 4 UTF-16 units.
        let r = utf16_match_range(&text, &m(2, 4, 2, 7));
        assert_eq!(text.slice(r).to_string(), "llo");
        // Beyond the end clamps rather than panicking.
        let r = utf16_match_range(&text, &m(9, 0, 9, 3));
        assert_eq!(r, text.len()..text.len());
        let r = utf16_match_range(&text, &m(3, 2, 3, 99));
        assert_eq!(text.slice(r).to_string(), "st");
    }
}
