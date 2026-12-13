//! Workspace search and replace. Results stream to the webview through a
//! channel in batches, so the first matches show while the walk goes on.

use super::blocking;
use crate::error::CmdResult;
use crate::state::AppState;
use saras_core::CoreError;
use saras_search::{
    FileMatches, ReplaceFile, ReplaceResult, SearchOverride, SearchQuery, SearchSummary,
};
use serde::Serialize;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};
use ts_rs::TS;

/// How often batched results are sent while a search runs.
const FLUSH_EVERY: Duration = Duration::from_millis(60);
const FLUSH_FILES: usize = 200;

#[derive(Clone, Serialize, TS)]
#[serde(rename_all = "camelCase", tag = "kind")]
#[ts(export)]
pub enum SearchEvent {
    Files { files: Vec<FileMatches> },
}

/// Search `root` (a granted folder). Starting a search cancels the one
/// before it. Returns once the search finished or was cancelled.
#[tauri::command]
pub async fn search_workspace(
    app: AppHandle,
    root: String,
    query: SearchQuery,
    overrides: Vec<SearchOverride>,
    search_id: u32,
    on_event: Channel<SearchEvent>,
) -> CmdResult<SearchSummary> {
    let state = app.state::<AppState>();
    let root = state.resolve(&root)?;
    if !root.is_dir() {
        return Err(CoreError::InvalidPath(format!("{} is not a folder", root.display())).into());
    }
    // Match open documents to walked files by canonical path, the form the
    // walk produces. Paths that are not granted are dropped.
    let overrides: Vec<SearchOverride> = overrides
        .into_iter()
        .filter_map(|o| {
            let path = state.resolve(&o.path).ok()?;
            Some(SearchOverride {
                path: path.to_string_lossy().into_owned(),
                content: o.content,
            })
        })
        .collect();
    let cancel = state.begin_search(search_id);
    blocking(move || {
        let mut batch = Vec::new();
        let mut last = Instant::now();
        let summary = saras_search::search(&root, &query, &overrides, &cancel, |found| {
            batch.push(found);
            if batch.len() >= FLUSH_FILES || last.elapsed() >= FLUSH_EVERY {
                let files = std::mem::take(&mut batch);
                if on_event.send(SearchEvent::Files { files }).is_err() {
                    cancel.store(true, Ordering::Relaxed);
                }
                last = Instant::now();
            }
        })?;
        if !batch.is_empty() {
            let _ = on_event.send(SearchEvent::Files { files: batch });
        }
        Ok(summary)
    })
    .await
}

#[tauri::command]
pub fn cancel_search(state: State<'_, AppState>, search_id: u32) {
    state.cancel_search(search_id);
}

/// Replace matches in files on disk. Each file is checked against the stamp
/// it had when searched and skipped if it changed since.
#[tauri::command]
pub async fn replace_in_files(
    state: State<'_, AppState>,
    query: SearchQuery,
    files: Vec<ReplaceFile>,
) -> CmdResult<Vec<ReplaceResult>> {
    let resolved = files
        .iter()
        .map(|f| state.resolve(&f.path).map(|p| (p, f.stamp)))
        .collect::<Result<Vec<_>, _>>()?;
    blocking(move || saras_search::replace_in_files(&query, &resolved)).await
}
