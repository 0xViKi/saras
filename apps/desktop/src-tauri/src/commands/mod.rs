//! IPC command handlers, grouped by area. Each handler validates its input,
//! resolves paths through the access registry, and runs filesystem or
//! database work on the blocking thread pool so the main thread stays free.

pub mod ai;
pub mod export;
pub mod files;
pub mod git;
pub mod large;
pub mod lsp;
pub mod search;
pub mod store;
pub mod terminal;
pub mod tools;
pub mod workspace;

use crate::error::CmdResult;
use crate::state::AppState;
use saras_core::CoreResult;
use saras_persistence::{RecentKind, RecentPath, RecoveryEntry};
use serde::Serialize;
use serde_json::Value;
use tauri::State;
use ts_rs::TS;

/// Run blocking work off the async runtime's core threads.
pub(crate) async fn blocking<T, F>(f: F) -> CmdResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> CoreResult<T> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| saras_core::CoreError::Internal(format!("task failed: {e}")))?
        .map_err(Into::into)
}

/// Everything the front-end needs to render its first frame, in one call.
#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Bootstrap {
    #[ts(type = "Record<string, unknown> | null")]
    pub settings: Option<Value>,
    #[ts(type = "Record<string, unknown> | null")]
    pub session: Option<Value>,
    /// User keybindings (`{ version, bindings }`), stored apart from settings.
    #[ts(type = "Record<string, unknown> | null")]
    pub keybindings: Option<Value>,
    pub recovery: Vec<RecoveryEntry>,
    pub recent_folders: Vec<RecentPath>,
    pub recent_files: Vec<RecentPath>,
    pub platform: String,
    pub path_separator: String,
    /// Files and folders named on the command line (already granted).
    pub startup: crate::startup::StartupPaths,
    /// Whether the start-up timing log is on (`SARAS_PERF`).
    pub perf: bool,
}

#[tauri::command]
pub async fn bootstrap(state: State<'_, AppState>) -> CmdResult<Bootstrap> {
    crate::perf::mark(crate::perf::PerfMark::Bootstrap);
    let store = state.store.clone();
    let startup = state.take_startup();
    blocking(move || {
        Ok(Bootstrap {
            settings: store.settings("global")?,
            session: store.session()?,
            keybindings: store.settings("keybindings")?,
            recovery: store.recovery()?,
            recent_folders: store.recent(RecentKind::Folder, 20)?,
            recent_files: store.recent(RecentKind::File, 30)?,
            platform: std::env::consts::OS.to_string(),
            path_separator: std::path::MAIN_SEPARATOR.to_string(),
            startup,
            perf: crate::perf::enabled(),
        })
    })
    .await
}
