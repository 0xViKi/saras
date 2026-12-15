//! Source control: a side panel over saras-git (the git command line).
//!
//! Rules (SECURITY.md, "Running programs"):
//! - Before any other git command, the repository's local config is read.
//!   If it has keys that make git run programs or read other files
//!   (`core.fsmonitor`, `core.hooksPath`, filters, ...), no command runs
//!   until the user trusts the repository. The choice is kept in state.db.
//! - Fetch, pull and push run only when the user asks, and can be cancelled.
//! - Discard asks first: it cannot be undone. Untracked files have no
//!   discard (they are not in Git).
//!
//! Every git command runs on a background thread.

use crate::session::StateStore;
use gpui_kit::component::input::{InputEvent, Textarea, TextareaState};
use gpui_kit::component::ActiveTheme as _;
use gpui_kit::prelude::*;
use gpui_kit::*;
use saras_file_service::{read_text, ReadOptions};
use saras_git::{locate, GitChange, GitFileState, GitOperation, GitStatus, Repo};
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

/// Largest file shown in a diff.
const DIFF_LIMIT: u64 = 8 * 1024 * 1024;

pub enum GitEvent {
    /// Show the changes in one file.
    Diff {
        label: String,
        /// The file in the work tree.
        path: PathBuf,
        old: Result<String, String>,
        new: Result<String, String>,
    },
    OpenFile(PathBuf),
    Message(String),
    /// The branch or the list of changes changed.
    Changed,
}

impl EventEmitter<GitEvent> for GitPanel {}

enum State {
    NoFolder,
    Loading,
    /// Git is not installed, or the repository could not be read.
    Failed(String),
    NotRepo,
    Untrusted {
        repo: Arc<Repo>,
        risky: Vec<String>,
    },
    Ready {
        repo: Arc<Repo>,
        status: GitStatus,
    },
}

#[derive(Clone, Copy, PartialEq)]
enum Section {
    Staged,
    Changes,
}

#[derive(Clone)]
enum Row {
    Header(Section, usize),
    Change(Section, GitChange),
}

#[derive(Clone, Copy, PartialEq)]
pub enum Remote {
    Fetch,
    Pull,
    Push,
}

impl Remote {
    fn verb(self) -> &'static str {
        match self {
            Remote::Fetch => "Fetching",
            Remote::Pull => "Pulling",
            Remote::Push => "Pushing",
        }
    }
}

pub struct GitPanel {
    state: State,
    folder: Option<PathBuf>,
    git_path: String,
    store: StateStore,
    message: Entity<TextareaState>,
    amend: bool,
    /// A local command is running ("Committing…").
    busy: Option<&'static str>,
    remote: Option<(Remote, Arc<AtomicBool>)>,
    rows: Vec<Row>,
    scroll: UniformListScrollHandle,
    /// Increased on every folder change, so stale results are dropped.
    generation: u64,
    _load: Option<Task<()>>,
    _remote_task: Option<Task<()>>,
    _subscriptions: Vec<Subscription>,
}

/// One-letter code for a change, as in `git status --short`.
fn letter(s: GitFileState) -> &'static str {
    match s {
        GitFileState::Modified => "M",
        GitFileState::TypeChanged => "T",
        GitFileState::Added => "A",
        GitFileState::Deleted => "D",
        GitFileState::Renamed => "R",
        GitFileState::Copied => "C",
        GitFileState::Unmerged => "!",
        GitFileState::Untracked => "U",
        GitFileState::Ignored => "I",
        GitFileState::Unmodified => " ",
    }
}

fn is_staged(c: &GitChange) -> bool {
    !c.conflict
        && !matches!(
            c.index,
            GitFileState::Unmodified | GitFileState::Untracked | GitFileState::Ignored
        )
}

fn is_unstaged(c: &GitChange) -> bool {
    c.conflict || !matches!(c.worktree, GitFileState::Unmodified | GitFileState::Ignored)
}

/// The rows of the change list: staged changes, then the others.
fn build_rows(status: &GitStatus) -> Vec<Row> {
    let mut rows = Vec::new();
    for (section, keep) in [
        (Section::Staged, is_staged as fn(&GitChange) -> bool),
        (Section::Changes, is_unstaged),
    ] {
        let items: Vec<&GitChange> = status.changes.iter().filter(|c| keep(c)).collect();
        if items.is_empty() {
            continue;
        }
        rows.push(Row::Header(section, items.len()));
        rows.extend(items.into_iter().map(|c| Row::Change(section, c.clone())));
    }
    rows
}

fn content(r: saras_core::CoreResult<saras_git::GitFileContent>) -> Result<String, String> {
    let c = r.map_err(|e| e.to_string())?;
    if c.missing {
        Ok(String::new())
    } else if c.binary {
        Err("This is a binary file; it has no text diff.".into())
    } else if c.too_large {
        Err("This file is too large to compare.".into())
    } else {
        Ok(c.text.unwrap_or_default())
    }
}

/// The remote for a first push: `origin`, else the only remote.
fn pick_remote(remotes: &[String]) -> Option<&str> {
    if let Some(r) = remotes.iter().find(|r| *r == "origin") {
        return Some(r);
    }
    match remotes {
        [only] => Some(only),
        _ => None,
    }
}

fn disk(path: &Path) -> Result<String, String> {
    if !path.exists() {
        return Ok(String::new());
    }
    read_text(
        path,
        ReadOptions {
            max_bytes: DIFF_LIMIT,
            ..ReadOptions::default()
        },
    )
    .map(|d| d.content)
    .map_err(|e| e.to_string())
}

impl GitPanel {
    pub fn new(store: StateStore, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let message = cx.new(|cx| {
            TextareaState::new(window, cx)
                .auto_grow(2, 8)
                .placeholder("Message (Ctrl+Enter to commit)")
        });
        let subs =
            vec![
                cx.subscribe_in(&message, window, |this, _, ev: &InputEvent, window, cx| {
                    if let InputEvent::PressEnter {
                        secondary: true, ..
                    } = ev
                    {
                        this.commit(window, cx);
                    }
                }),
            ];
        Self {
            state: State::NoFolder,
            folder: None,
            git_path: String::new(),
            store,
            message,
            amend: false,
            busy: None,
            remote: None,
            rows: Vec::new(),
            scroll: UniformListScrollHandle::new(),
            generation: 0,
            _load: None,
            _remote_task: None,
            _subscriptions: subs,
        }
    }

    /// The branch name for the status bar.
    pub fn branch(&self) -> Option<String> {
        match &self.state {
            State::Ready { status, .. } => Some(match &status.branch {
                Some(b) => b.clone(),
                None => status
                    .head
                    .as_deref()
                    .map(|h| format!("({})", &h[..h.len().min(8)]))
                    .unwrap_or_else(|| "(no commits)".into()),
            }),
            _ => None,
        }
    }

    /// The repository, only when the user may run commands in it.
    pub fn repo(&self) -> Option<Arc<Repo>> {
        match &self.state {
            State::Ready { repo, .. } => Some(repo.clone()),
            _ => None,
        }
    }

    pub fn focus_message(&self, window: &mut Window, cx: &mut Context<Self>) {
        self.message.update(cx, |m, cx| m.focus(window, cx));
    }

    /// Open `folder` (or nothing). Finds git and the repository, and checks
    /// its config, on a background thread.
    pub fn set_folder(&mut self, folder: Option<PathBuf>, git_path: &str, cx: &mut Context<Self>) {
        if self.folder == folder && self.git_path == git_path {
            return;
        }
        self.folder = folder.clone();
        self.git_path = git_path.to_string();
        self.generation += 1;
        self.rows.clear();
        let Some(folder) = folder else {
            self.state = State::NoFolder;
            self._load = None;
            cx.emit(GitEvent::Changed);
            cx.notify();
            return;
        };
        self.state = State::Loading;
        let custom = git_path.to_string();
        let trusted = self.store.trusted_git_dirs();
        let generation = self.generation;
        self._load = Some(cx.spawn(async move |this, cx| {
            let state = cx
                .background_spawn(async move {
                    let git = match locate(Some(&custom)) {
                        Ok(g) => g,
                        Err(e) => return State::Failed(e.to_string()),
                    };
                    let repo = match Repo::discover(&git, &folder) {
                        Ok(Some(r)) => Arc::new(r),
                        Ok(None) => return State::NotRepo,
                        Err(e) => return State::Failed(e.to_string()),
                    };
                    let risky = match repo.risky_config() {
                        Ok(r) => r,
                        Err(e) => return State::Failed(e.to_string()),
                    };
                    let git_dir = repo.git_dir().to_string_lossy().into_owned();
                    if !risky.is_empty() && !trusted.contains(&git_dir) {
                        return State::Untrusted { repo, risky };
                    }
                    match repo.status() {
                        Ok(status) => State::Ready { repo, status },
                        Err(e) => State::Failed(e.to_string()),
                    }
                })
                .await;
            let _ = this.update(cx, |this, cx| {
                if this.generation == generation {
                    this.set_state(state, cx);
                }
            });
        }));
        cx.notify();
    }

    fn set_state(&mut self, state: State, cx: &mut Context<Self>) {
        self.rows = match &state {
            State::Ready { status, .. } => build_rows(status),
            _ => Vec::new(),
        };
        self.state = state;
        cx.emit(GitEvent::Changed);
        cx.notify();
    }

    /// Read the status again (after a save, a commit, ...).
    pub fn refresh(&mut self, cx: &mut Context<Self>) {
        let Some(repo) = self.repo() else { return };
        let generation = self.generation;
        self._load = Some(cx.spawn(async move |this, cx| {
            let r = cx
                .background_spawn({
                    let repo = repo.clone();
                    async move { repo.status() }
                })
                .await;
            let _ = this.update(cx, |this, cx| {
                if this.generation != generation {
                    return;
                }
                match r {
                    Ok(status) => this.set_state(State::Ready { repo, status }, cx),
                    Err(e) => cx.emit(GitEvent::Message(format!("Git: {e}"))),
                }
            });
        }));
    }

    fn trust(&mut self, cx: &mut Context<Self>) {
        let State::Untrusted { repo, .. } = &self.state else {
            return;
        };
        let repo = repo.clone();
        let git_dir = repo.git_dir().to_string_lossy().into_owned();
        if let Err(e) = self.store.trust_git_dir(&git_dir) {
            cx.emit(GitEvent::Message(format!(
                "Could not trust the repository: {e}"
            )));
            return;
        }
        self.set_state(
            State::Ready {
                repo,
                status: GitStatus::default(),
            },
            cx,
        );
        self.refresh(cx);
    }

    /// Run a local command, then refresh.
    fn run(
        &mut self,
        what: &'static str,
        f: impl FnOnce(&Repo) -> saras_core::CoreResult<()> + Send + 'static,
        cx: &mut Context<Self>,
    ) {
        let Some(repo) = self.repo() else { return };
        if self.busy.is_some() {
            return;
        }
        self.busy = Some(what);
        cx.notify();
        cx.spawn(async move |this, cx| {
            let r = cx.background_spawn(async move { f(&repo) }).await;
            let _ = this.update(cx, |this, cx| {
                this.busy = None;
                if let Err(e) = r {
                    cx.emit(GitEvent::Message(format!("Git: {e}")));
                }
                this.refresh(cx);
            });
        })
        .detach();
    }

    pub fn switch_branch(&mut self, item: crate::workbench::BranchItem, cx: &mut Context<Self>) {
        use crate::workbench::BranchItem;
        match item {
            BranchItem::Existing(b) if b.current => {}
            BranchItem::Existing(b) => self.run(
                "Switching branch",
                move |r| r.checkout(&b.name, b.remote),
                cx,
            ),
            BranchItem::Create(name) => {
                self.run("Creating branch", move |r| r.create_branch(&name), cx)
            }
        }
    }

    fn stage(&mut self, paths: Vec<String>, cx: &mut Context<Self>) {
        self.run("Staging", move |r| r.stage(&paths), cx);
    }

    fn unstage(&mut self, paths: Vec<String>, cx: &mut Context<Self>) {
        self.run("Unstaging", move |r| r.unstage(&paths), cx);
    }

    fn discard(&mut self, change: GitChange, window: &mut Window, cx: &mut Context<Self>) {
        let answer = window.prompt(
            PromptLevel::Warning,
            &format!("Discard changes in {}?", change.path),
            Some("You cannot undo this."),
            &["Discard", "Cancel"],
            cx,
        );
        cx.spawn(async move |this, cx| {
            if answer.await != Ok(0) {
                return;
            }
            let _ = this.update(cx, |this, cx| {
                let paths = vec![change.path];
                this.run("Discarding", move |r| r.discard(&paths), cx);
            });
        })
        .detach();
    }

    pub fn commit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let message = self.message.read(cx).value().trim().to_string();
        if self.repo().is_none() || self.busy.is_some() {
            return;
        }
        if message.is_empty() {
            cx.emit(GitEvent::Message("Type a commit message first.".into()));
            return;
        }
        let staged = self
            .rows
            .iter()
            .any(|r| matches!(r, Row::Header(Section::Staged, _)));
        if !staged && !self.amend {
            cx.emit(GitEvent::Message(
                "Nothing is staged. Stage changes with + first.".into(),
            ));
            return;
        }
        let Some(repo) = self.repo() else { return };
        let amend = self.amend;
        self.busy = Some("Committing");
        cx.notify();
        let input = self.message.clone();
        cx.spawn_in(window, async move |this, cx| {
            let r = cx
                .background_spawn(async move { repo.commit(&message, amend, false) })
                .await;
            let _ = this.update_in(cx, |this, window, cx| {
                this.busy = None;
                match r {
                    Ok(c) => {
                        input.update(cx, |m, cx| m.set_value("", window, cx));
                        this.amend = false;
                        cx.emit(GitEvent::Message(format!(
                            "Committed {}: {}",
                            &c.hash[..c.hash.len().min(8)],
                            c.subject
                        )));
                    }
                    Err(e) => cx.emit(GitEvent::Message(format!("Commit failed: {e}"))),
                }
                this.refresh(cx);
            });
        })
        .detach();
    }

    /// Fetch, pull or push. Runs only on the user's request.
    pub fn remote(&mut self, op: Remote, cx: &mut Context<Self>) {
        let Some(repo) = self.repo() else {
            cx.emit(GitEvent::Message(
                "Open a trusted Git repository first.".into(),
            ));
            return;
        };
        if self.remote.is_some() {
            return;
        }
        // A branch without an upstream is pushed to `origin` (or the only
        // remote) and remembers it.
        let needs_upstream = matches!(
            &self.state,
            State::Ready { status, .. } if op == Remote::Push && status.upstream.is_none()
        );
        let cancel = Arc::new(AtomicBool::new(false));
        self.remote = Some((op, cancel.clone()));
        cx.notify();
        self._remote_task = Some(cx.spawn(async move |this, cx| {
            let flag = cancel.clone();
            let r = cx
                .background_spawn(async move {
                    match op {
                        Remote::Fetch => repo.fetch(&flag),
                        Remote::Pull => repo.pull(&flag),
                        Remote::Push if needs_upstream => {
                            let remotes = repo.remotes()?;
                            let remote = pick_remote(&remotes).ok_or_else(|| {
                                saras_core::CoreError::InvalidInput(
                                    "this branch has no upstream, and there is no single remote \
                                     to push to (use the terminal)"
                                        .into(),
                                )
                            })?;
                            repo.push(Some(remote), &flag)
                        }
                        Remote::Push => repo.push(None, &flag),
                    }
                })
                .await;
            let _ = this.update(cx, |this, cx| {
                this.remote = None;
                let msg = match r {
                    _ if cancel.load(Ordering::Relaxed) => "Git: stopped.".to_string(),
                    Ok(out) => {
                        let last = out.output.lines().rev().find(|l| !l.trim().is_empty());
                        format!("Git: done. {}", last.unwrap_or("").trim())
                    }
                    Err(e) => format!("Git: {e}"),
                };
                cx.emit(GitEvent::Message(msg));
                this.refresh(cx);
            });
        }));
    }

    pub fn cancel_remote(&mut self, cx: &mut Context<Self>) {
        if let Some((_, flag)) = &self.remote {
            flag.store(true, Ordering::Relaxed);
            cx.notify();
        }
    }

    fn open_diff(&mut self, section: Section, change: GitChange, cx: &mut Context<Self>) {
        let Some(repo) = self.repo() else { return };
        cx.spawn(async move |this, cx| {
            let ev = cx
                .background_spawn(async move {
                    let path = change.path.clone();
                    let old_path = change.orig_path.as_deref().unwrap_or(&path);
                    let (label, old, new) = match section {
                        Section::Staged => {
                            let old = if change.index == GitFileState::Added {
                                Ok(String::new())
                            } else {
                                content(repo.file_at(Some("HEAD"), old_path))
                            };
                            ("HEAD ↔ Index", old, content(repo.file_at(None, &path)))
                        }
                        Section::Changes => {
                            let old = match change.worktree {
                                GitFileState::Untracked => Ok(String::new()),
                                _ if change.conflict => content(repo.file_at(Some("HEAD"), &path)),
                                _ => content(repo.file_at(None, &path)),
                            };
                            ("Index ↔ Working Tree", old, disk(&repo.root().join(&path)))
                        }
                    };
                    GitEvent::Diff {
                        path: repo.root().join(&path),
                        label: format!("{path} · {label}"),
                        old,
                        new,
                    }
                })
                .await;
            let _ = this.update(cx, |_, cx| cx.emit(ev));
        })
        .detach();
    }

    fn status_line(&self) -> Option<String> {
        if let Some((op, flag)) = &self.remote {
            return Some(if flag.load(Ordering::Relaxed) {
                "Stopping…".to_string()
            } else {
                format!("{}…", op.verb())
            });
        }
        self.busy.map(|b| format!("{b}…"))
    }
}

impl Render for GitPanel {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme();
        let (muted, hover, fg, border) = (
            theme.muted_foreground,
            theme.list_hover,
            theme.foreground,
            theme.border,
        );
        let (green, red, yellow, blue) = (theme.green, theme.red, theme.yellow, theme.blue);
        let note = |text: String| div().p_3().text_color(muted).child(text).into_any_element();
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
        let (repo_status, operation) = match &self.state {
            State::NoFolder => return div().child(note("Open a folder to use Git.".into())),
            State::Loading => return div().child(note("Reading the repository…".into())),
            State::NotRepo => {
                return div().child(note("The open folder is not in a Git repository.".into()))
            }
            State::Failed(e) => return div().child(note(e.clone())),
            State::Untrusted { risky, .. } => {
                let keys = risky.join(", ");
                return div()
                    .p_3()
                    .flex()
                    .flex_col()
                    .gap_2()
                    .child(
                        div()
                            .text_color(yellow)
                            .child("This repository's config can make Git run programs:"),
                    )
                    .child(div().text_color(fg).child(keys))
                    .child(div().text_color(muted).child(
                        "Saras runs no Git command here until you trust the repository. \
                         Trust it only if you know where it came from.",
                    ))
                    .child(
                        button("git-trust", "Trust Repository")
                            .on_click(cx.listener(|this, _, _, cx| this.trust(cx))),
                    );
            }
            State::Ready { status, .. } => (status.clone(), status.operation),
        };
        let busy = self.status_line();
        let running = self.remote.is_some();
        let branch = self.branch().unwrap_or_default();
        let sync = match (&repo_status.upstream, repo_status.ahead, repo_status.behind) {
            (None, _, _) => "no upstream".to_string(),
            (Some(_), 0, 0) => "up to date".to_string(),
            (Some(_), a, b) => format!("↑{a} ↓{b}"),
        };
        let remote_button = |id: &'static str, label: &'static str, op: Remote| {
            button(id, label)
                .when(running, |b| b.opacity(0.5))
                .on_click(cx.listener(move |this, _, _, cx| this.remote(op, cx)))
        };
        let header = div()
            .px_2()
            .py_1()
            .flex()
            .flex_col()
            .gap_1()
            .child(
                div()
                    .flex()
                    .justify_between()
                    .child(div().text_color(fg).child(format!("⎇ {branch}")))
                    .child(div().text_color(muted).child(sync)),
            )
            .child(
                div()
                    .flex()
                    .gap_1()
                    .text_xs()
                    .child(
                        button("git-refresh", "Refresh")
                            .on_click(cx.listener(|this, _, _, cx| this.refresh(cx))),
                    )
                    .child(remote_button("git-fetch", "Fetch", Remote::Fetch))
                    .child(remote_button("git-pull", "Pull", Remote::Pull))
                    .child(remote_button("git-push", "Push", Remote::Push))
                    .when(running, |d| {
                        d.child(
                            button("git-cancel", "Stop")
                                .text_color(red)
                                .on_click(cx.listener(|this, _, _, cx| this.cancel_remote(cx))),
                        )
                    }),
            )
            .when_some(operation, |d, op| {
                let name = match op {
                    GitOperation::Merge => "A merge",
                    GitOperation::Rebase => "A rebase",
                    GitOperation::CherryPick => "A cherry-pick",
                    GitOperation::Revert => "A revert",
                    GitOperation::Bisect => "A bisect",
                };
                d.child(
                    div()
                        .text_color(yellow)
                        .child(format!("{name} is in progress.")),
                )
            })
            .when_some(busy, |d, b| d.child(div().text_color(muted).child(b)));

        let amend = self.amend;
        let commit = div()
            .px_2()
            .pb_2()
            .flex()
            .flex_col()
            .gap_1()
            .child(Textarea::new(&self.message))
            .child(
                div()
                    .flex()
                    .justify_between()
                    .items_center()
                    .child(
                        div()
                            .id("git-amend")
                            .flex()
                            .gap_1()
                            .text_color(if amend { fg } else { muted })
                            .child(if amend { "☑ Amend" } else { "☐ Amend" })
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.amend = !this.amend;
                                cx.notify();
                            })),
                    )
                    .child(
                        button("git-commit", "Commit")
                            .when(self.busy.is_some(), |b| b.opacity(0.5))
                            .on_click(cx.listener(|this, _, window, cx| this.commit(window, cx))),
                    ),
            );

        let list = if self.rows.is_empty() {
            note(if repo_status.truncated {
                "Too many changes to list.".into()
            } else {
                "No changes.".into()
            })
        } else {
            uniform_list(
                "git-changes",
                self.rows.len(),
                cx.processor(move |this, range: Range<usize>, _, cx| {
                    range
                        .filter_map(|ix| this.rows.get(ix).cloned().map(|r| (ix, r)))
                        .map(|(ix, row)| match row {
                            Row::Header(section, n) => {
                                let paths: Vec<String> = this
                                    .rows
                                    .iter()
                                    .filter_map(|r| match r {
                                        Row::Change(s, c) if *s == section => Some(c.path.clone()),
                                        _ => None,
                                    })
                                    .collect();
                                let (title, action) = match section {
                                    Section::Staged => ("STAGED CHANGES", "− all"),
                                    Section::Changes => ("CHANGES", "+ all"),
                                };
                                div()
                                    .id(ix)
                                    .w_full()
                                    .h(px(24.0))
                                    .px_2()
                                    .flex()
                                    .items_center()
                                    .justify_between()
                                    .text_xs()
                                    .text_color(muted)
                                    .child(format!("{title}  {n}"))
                                    .child(
                                        div()
                                            .id(("git-all", ix))
                                            .px_1()
                                            .rounded_sm()
                                            .hover(|s| s.bg(hover).text_color(fg))
                                            .child(action)
                                            .on_click(cx.listener(move |this, _, _, cx| {
                                                match section {
                                                    Section::Staged => {
                                                        this.unstage(paths.clone(), cx)
                                                    }
                                                    Section::Changes => {
                                                        this.stage(paths.clone(), cx)
                                                    }
                                                }
                                            })),
                                    )
                            }
                            Row::Change(section, change) => {
                                let state = match section {
                                    Section::Staged => change.index,
                                    Section::Changes => change.worktree,
                                };
                                let code = if change.conflict { "!" } else { letter(state) };
                                let color = match code {
                                    "A" | "U" => green,
                                    "D" | "!" => red,
                                    "R" | "C" => blue,
                                    _ => yellow,
                                };
                                let p = Path::new(&change.path);
                                let name = p
                                    .file_name()
                                    .map(|n| n.to_string_lossy().into_owned())
                                    .unwrap_or_else(|| change.path.clone());
                                let dir = p
                                    .parent()
                                    .map(|d| d.to_string_lossy().into_owned())
                                    .unwrap_or_default();
                                let icon = |id: &'static str, label: &'static str| {
                                    div()
                                        .id((id, ix))
                                        .px_1()
                                        .rounded_sm()
                                        .text_color(muted)
                                        .hover(|s| s.bg(border).text_color(fg))
                                        .child(label)
                                };
                                let full = this.repo().map(|r| r.root().join(&change.path));
                                let (c1, c2, c3) = (change.clone(), change.clone(), change.clone());
                                let mut actions = div().flex().flex_none().gap_0p5();
                                if let Some(full) = full.filter(|f| f.is_file()) {
                                    actions = actions.child(icon("git-open", "Open").on_click(
                                        cx.listener(move |_, _, _, cx| {
                                            cx.stop_propagation();
                                            cx.emit(GitEvent::OpenFile(full.clone()));
                                        }),
                                    ));
                                }
                                actions = match section {
                                    Section::Staged => {
                                        actions.child(icon("git-unstage", "−").on_click(
                                            cx.listener(move |this, _, _, cx| {
                                                cx.stop_propagation();
                                                this.unstage(vec![c1.path.clone()], cx);
                                            }),
                                        ))
                                    }
                                    // Untracked files are not in Git, so there is
                                    // nothing to restore them to.
                                    Section::Changes => actions
                                        .when(change.worktree != GitFileState::Untracked, |a| {
                                            a.child(icon("git-discard", "↺").on_click(cx.listener(
                                                move |this, _, window, cx| {
                                                    cx.stop_propagation();
                                                    this.discard(c2.clone(), window, cx);
                                                },
                                            )))
                                        })
                                        .child(icon("git-stage", "+").on_click(cx.listener(
                                            move |this, _, _, cx| {
                                                cx.stop_propagation();
                                                this.stage(vec![c1.path.clone()], cx);
                                            },
                                        ))),
                                };
                                div()
                                    .id(ix)
                                    .w_full()
                                    .h(px(24.0))
                                    .px_2()
                                    .flex()
                                    .items_center()
                                    .gap_2()
                                    .whitespace_nowrap()
                                    .overflow_hidden()
                                    .hover(|s| s.bg(hover))
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        this.open_diff(section, c3.clone(), cx)
                                    }))
                                    .child(
                                        div().flex_none().w(px(12.0)).text_color(color).child(code),
                                    )
                                    .child(div().flex_none().text_color(fg).child(name))
                                    .child(
                                        div()
                                            .flex_1()
                                            .min_w_0()
                                            .overflow_hidden()
                                            .text_color(muted)
                                            .text_xs()
                                            .child(dir),
                                    )
                                    .child(actions)
                            }
                        })
                        .collect()
                }),
            )
            .track_scroll(&self.scroll)
            .flex_1()
            .into_any_element()
        };
        div()
            .size_full()
            .flex()
            .flex_col()
            .child(header)
            .child(commit)
            .child(div().flex_1().min_h_0().flex().flex_col().child(list))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    // `gpui_kit::*` brings GPUI's own `test` attribute into scope.
    use core::prelude::v1::test;

    fn change(path: &str, index: GitFileState, worktree: GitFileState) -> GitChange {
        GitChange {
            path: path.into(),
            orig_path: None,
            index,
            worktree,
            conflict: false,
            submodule: false,
        }
    }

    #[test]
    fn rows_split_staged_and_unstaged() {
        use GitFileState::*;
        let status = GitStatus {
            changes: vec![
                change("a", Modified, Modified),
                change("b", Added, Unmodified),
                change("c", Untracked, Untracked),
            ],
            ..GitStatus::default()
        };
        let rows = build_rows(&status);
        let names: Vec<String> = rows
            .iter()
            .map(|r| match r {
                Row::Header(Section::Staged, n) => format!("staged {n}"),
                Row::Header(Section::Changes, n) => format!("changes {n}"),
                Row::Change(_, c) => c.path.clone(),
            })
            .collect();
        assert_eq!(names, ["staged 2", "a", "b", "changes 2", "a", "c"]);
    }

    #[test]
    fn first_push_prefers_origin() {
        let r = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(pick_remote(&r(&["up", "origin"])), Some("origin"));
        assert_eq!(pick_remote(&r(&["up"])), Some("up"));
        assert_eq!(pick_remote(&r(&["a", "b"])), None);
        assert_eq!(pick_remote(&r(&[])), None);
    }
}
