//! Source control through the git command-line tool.
//!
//! A repository is registered with `git_open` before any other command can
//! use it. If its local configuration would make git run programs (see
//! `Repo::risky_config`), every command is refused until the user trusts
//! the repository with `git_trust`; the choice is stored natively.

use super::blocking;
use crate::error::CmdResult;
use crate::state::AppState;
use saras_core::{CoreError, CoreResult};
use saras_git::{
    GitBranch, GitCommit, GitCommitFile, GitFileContent, GitInfo, GitOutput, GitStatus, Repo,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::State;
use ts_rs::TS;

const TRUST_SCOPE: &str = "native:git-trust";

struct RepoEntry {
    repo: Repo,
    risky: Vec<String>,
    trusted: bool,
}

#[derive(Default)]
pub struct GitState {
    /// The located executable, and the custom path it was located with.
    info: Option<(Option<String>, GitInfo)>,
    repos: HashMap<PathBuf, RepoEntry>,
    ops: HashMap<u32, Arc<AtomicBool>>,
}

pub type SharedGit = Arc<Mutex<GitState>>;

/// What git work needs from the app state, cheap to move into a closure.
#[derive(Clone)]
struct Ctx {
    git: SharedGit,
    store: Arc<saras_persistence::Store>,
}

impl Ctx {
    fn new(state: &AppState) -> Self {
        Self {
            git: state.git.clone(),
            store: state.store.clone(),
        }
    }
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitRepoInfo {
    pub root: String,
    pub git_dir: String,
    /// Repository settings that run programs; empty when there are none.
    pub risky_config: Vec<String>,
    /// Commands may run: the repository has no such settings, or the user
    /// trusted it.
    pub trusted: bool,
}

#[derive(Debug, Clone, Copy, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum GitRemoteOp {
    Fetch,
    Pull,
    Push,
}

fn lock(git: &SharedGit) -> std::sync::MutexGuard<'_, GitState> {
    git.lock().unwrap_or_else(|e| e.into_inner())
}

fn git_info(state: &Ctx, custom: Option<String>) -> CoreResult<GitInfo> {
    let custom = custom.filter(|s| !s.trim().is_empty());
    if let Some((path, info)) = lock(&state.git).info.as_ref() {
        if *path == custom {
            return Ok(info.clone());
        }
    }
    let info = saras_git::locate(custom.as_deref())?;
    lock(&state.git).info = Some((custom, info.clone()));
    Ok(info)
}

fn trusted_dirs(state: &Ctx) -> CoreResult<Vec<String>> {
    Ok(state
        .store
        .settings(TRUST_SCOPE)?
        .and_then(|v| serde_json::from_value::<Vec<String>>(v.get("gitDirs")?.clone()).ok())
        .unwrap_or_default())
}

/// The registered repository at `root`, if commands may run in it.
fn repo(state: &AppState, root: &str) -> CoreResult<Repo> {
    let guard = lock(&state.git);
    let entry = guard
        .repos
        .get(Path::new(root))
        .ok_or_else(|| CoreError::InvalidInput(format!("{root} is not an open repository")))?;
    if !entry.trusted {
        return Err(CoreError::AccessNotGranted(PathBuf::from(root)));
    }
    Ok(entry.repo.clone())
}

/// Locate git. Fails with kind `unavailable` when it is not installed.
#[tauri::command]
pub async fn git_locate(
    state: State<'_, AppState>,
    custom_path: Option<String>,
) -> CmdResult<GitInfo> {
    let state = Ctx::new(&state);
    blocking(move || git_info(&state, custom_path)).await
}

/// Find the repository containing a granted folder or file.
#[tauri::command]
pub async fn git_open(
    state: State<'_, AppState>,
    path: String,
    custom_path: Option<String>,
) -> CmdResult<Option<GitRepoInfo>> {
    let dir = state.resolve(&path)?;
    let state = Ctx::new(&state);
    blocking(move || {
        let info = git_info(&state, custom_path)?;
        let dir = if dir.is_dir() {
            dir
        } else {
            dir.parent().map(Path::to_path_buf).unwrap_or(dir)
        };
        let Some(repo) = Repo::discover(&info, &dir)? else {
            return Ok(None);
        };
        let risky = repo.risky_config()?;
        let git_dir = repo.git_dir().to_string_lossy().into_owned();
        let trusted = risky.is_empty() || trusted_dirs(&state)?.contains(&git_dir);
        let out = GitRepoInfo {
            root: repo.root().to_string_lossy().into_owned(),
            git_dir,
            risky_config: risky.clone(),
            trusted,
        };
        lock(&state.git).repos.insert(
            repo.root().to_path_buf(),
            RepoEntry {
                repo,
                risky,
                trusted,
            },
        );
        Ok(Some(out))
    })
    .await
}

/// Let git run in a repository whose configuration runs programs.
#[tauri::command]
pub async fn git_trust(state: State<'_, AppState>, root: String) -> CmdResult<()> {
    let state = Ctx::new(&state);
    blocking(move || {
        let git_dir = {
            let mut guard = lock(&state.git);
            let entry = guard.repos.get_mut(Path::new(&root)).ok_or_else(|| {
                CoreError::InvalidInput(format!("{root} is not an open repository"))
            })?;
            entry.trusted = true;
            tracing::info!(root, risky = ?entry.risky, "repository trusted");
            entry.repo.git_dir().to_string_lossy().into_owned()
        };
        let mut dirs = trusted_dirs(&state)?;
        if !dirs.contains(&git_dir) {
            dirs.push(git_dir);
            state
                .store
                .put_settings(TRUST_SCOPE, &serde_json::json!({ "gitDirs": dirs }))?;
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn git_close(state: State<'_, AppState>, root: String) -> CmdResult<()> {
    lock(&state.git).repos.remove(Path::new(&root));
    Ok(())
}

macro_rules! with_repo {
    ($state:expr, $root:expr, |$repo:ident| $body:expr) => {{
        let $repo = repo(&$state, &$root)?;
        blocking(move || $body).await
    }};
}

#[tauri::command]
pub async fn git_status(state: State<'_, AppState>, root: String) -> CmdResult<GitStatus> {
    with_repo!(state, root, |r| r.status())
}

/// A file at a revision ("HEAD" or a commit id) or, without one, in the index.
#[tauri::command]
pub async fn git_file(
    state: State<'_, AppState>,
    root: String,
    rev: Option<String>,
    path: String,
) -> CmdResult<GitFileContent> {
    with_repo!(state, root, |r| r.file_at(rev.as_deref(), &path))
}

/// Index blob ids by path, to tell when a staged file changed.
#[tauri::command]
pub async fn git_index_ids(
    state: State<'_, AppState>,
    root: String,
    paths: Vec<String>,
) -> CmdResult<HashMap<String, String>> {
    with_repo!(state, root, |r| r
        .index_ids(&paths)
        .map(|v| v.into_iter().collect()))
}

#[tauri::command]
pub async fn git_stage(
    state: State<'_, AppState>,
    root: String,
    paths: Vec<String>,
) -> CmdResult<()> {
    with_repo!(state, root, |r| r.stage(&paths))
}

#[tauri::command]
pub async fn git_unstage(
    state: State<'_, AppState>,
    root: String,
    paths: Vec<String>,
) -> CmdResult<()> {
    with_repo!(state, root, |r| r.unstage(&paths))
}

/// Throw away working-tree changes: tracked files go back to their staged
/// content; untracked files go to the trash (they must be in a granted
/// folder).
#[tauri::command]
pub async fn git_discard(
    state: State<'_, AppState>,
    root: String,
    tracked: Vec<String>,
    untracked: Vec<String>,
) -> CmdResult<()> {
    let r = repo(&state, &root)?;
    let mut doomed = Vec::new();
    for p in &untracked {
        saras_git::repo::check_rel_path(p)?;
        let abs = r.root().join(p);
        doomed.push(state.resolve(&abs.to_string_lossy())?);
    }
    blocking(move || {
        r.discard(&tracked)?;
        for path in doomed {
            saras_file_service::ops::delete(&path, true)?;
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn git_commit(
    state: State<'_, AppState>,
    root: String,
    message: String,
    amend: bool,
    signoff: bool,
) -> CmdResult<GitCommit> {
    with_repo!(state, root, |r| r.commit(&message, amend, signoff))
}

#[tauri::command]
pub async fn git_head_message(state: State<'_, AppState>, root: String) -> CmdResult<String> {
    with_repo!(state, root, |r| r.head_message())
}

#[tauri::command]
pub async fn git_log(
    state: State<'_, AppState>,
    root: String,
    path: Option<String>,
    skip: usize,
    limit: usize,
) -> CmdResult<Vec<GitCommit>> {
    with_repo!(state, root, |r| r.log(None, path.as_deref(), skip, limit))
}

#[tauri::command]
pub async fn git_commit_files(
    state: State<'_, AppState>,
    root: String,
    hash: String,
) -> CmdResult<Vec<GitCommitFile>> {
    with_repo!(state, root, |r| r.commit_files(&hash))
}

#[tauri::command]
pub async fn git_branches(state: State<'_, AppState>, root: String) -> CmdResult<Vec<GitBranch>> {
    with_repo!(state, root, |r| r.branches())
}

#[tauri::command]
pub async fn git_remotes(state: State<'_, AppState>, root: String) -> CmdResult<Vec<String>> {
    with_repo!(state, root, |r| r.remotes())
}

#[tauri::command]
pub async fn git_checkout(
    state: State<'_, AppState>,
    root: String,
    name: String,
    remote: bool,
) -> CmdResult<()> {
    with_repo!(state, root, |r| r.checkout(&name, remote))
}

#[tauri::command]
pub async fn git_create_branch(
    state: State<'_, AppState>,
    root: String,
    name: String,
) -> CmdResult<()> {
    with_repo!(state, root, |r| r.create_branch(&name))
}

/// Fetch, pull or push. Runs until done or `git_cancel(opId)`.
#[tauri::command]
pub async fn git_remote(
    state: State<'_, AppState>,
    root: String,
    op: GitRemoteOp,
    set_upstream: Option<String>,
    op_id: u32,
) -> CmdResult<GitOutput> {
    let r = repo(&state, &root)?;
    let flag = Arc::new(AtomicBool::new(false));
    lock(&state.git).ops.insert(op_id, flag.clone());
    let cancel = flag.clone();
    let result = blocking(move || match op {
        GitRemoteOp::Fetch => r.fetch(&cancel),
        GitRemoteOp::Pull => r.pull(&cancel),
        GitRemoteOp::Push => r.push(set_upstream.as_deref(), &cancel),
    })
    .await;
    lock(&state.git).ops.remove(&op_id);
    result
}

#[tauri::command]
pub async fn git_cancel(state: State<'_, AppState>, op_id: u32) -> CmdResult<()> {
    if let Some(flag) = lock(&state.git).ops.get(&op_id) {
        flag.store(true, Ordering::Relaxed);
    }
    Ok(())
}
