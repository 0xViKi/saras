use super::blocking;
use crate::error::CmdResult;
use crate::state::AppState;
use saras_core::{CoreError, DirEntry};
use saras_persistence::RecentKind;
use saras_workspace::{FileIndex, WorkspaceWatcher};
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use ts_rs::TS;

/// Upper bound on files returned for quick open.
const INDEX_LIMIT: usize = 200_000;

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WorkspaceInfo {
    pub root: String,
    pub name: String,
}

#[tauri::command]
pub async fn open_folder_dialog(app: AppHandle) -> CmdResult<Option<WorkspaceInfo>> {
    let Some(fp) = app
        .dialog()
        .file()
        .set_title("Open Folder")
        .blocking_pick_folder()
    else {
        return Ok(None);
    };
    let path = fp
        .into_path()
        .map_err(|e| CoreError::InvalidPath(e.to_string()))?;
    let root = app.state::<AppState>().grant_folder(&path)?;
    activate(&app, root).map(Some)
}

/// Reopen a folder from the recent list (or the restored session). Only
/// folders the user opened before are accepted.
#[tauri::command]
pub async fn open_recent_folder(app: AppHandle, path: String) -> CmdResult<WorkspaceInfo> {
    let state = app.state::<AppState>();
    let known = state
        .store
        .recent(RecentKind::Folder, usize::MAX)?
        .into_iter()
        .any(|r| r.path == path);
    if !known {
        return Err(CoreError::AccessNotGranted(PathBuf::from(path)).into());
    }
    let root = state.grant_folder(Path::new(&path))?;
    activate(&app, root)
}

fn activate(app: &AppHandle, root: PathBuf) -> CmdResult<WorkspaceInfo> {
    let state = app.state::<AppState>();
    if !state.is_watching(&root) {
        let handle = app.clone();
        match WorkspaceWatcher::start(&root, move |batch| {
            let _ = handle.emit("workspace-changed", batch);
        }) {
            Ok(w) => state.set_watcher(root.clone(), w),
            // Not fatal: the explorer still works, it just won't auto-refresh.
            Err(e) => tracing::warn!(error = %e, "file watching unavailable"),
        }
    }
    let name = root.file_name().map_or_else(
        || root.to_string_lossy().into_owned(),
        |n| n.to_string_lossy().into_owned(),
    );
    Ok(WorkspaceInfo {
        root: root.to_string_lossy().into_owned(),
        name,
    })
}

#[tauri::command]
pub async fn close_folder(state: State<'_, AppState>, root: String) -> CmdResult<()> {
    let root = PathBuf::from(root);
    state.stop_watcher(&root);
    state.access.revoke_root(&root)?;
    Ok(())
}

#[tauri::command]
pub async fn list_dir(state: State<'_, AppState>, path: String) -> CmdResult<Vec<DirEntry>> {
    let resolved = state.resolve(&path)?;
    blocking(move || saras_file_service::ops::list_dir(&resolved)).await
}

#[tauri::command]
pub async fn create_file(state: State<'_, AppState>, path: String) -> CmdResult<String> {
    let resolved = state.resolve_inside_root(&path)?;
    blocking(move || {
        saras_file_service::ops::create_file(&resolved)?;
        Ok(resolved.to_string_lossy().into_owned())
    })
    .await
}

#[tauri::command]
pub async fn create_dir(state: State<'_, AppState>, path: String) -> CmdResult<String> {
    let resolved = state.resolve_inside_root(&path)?;
    blocking(move || {
        saras_file_service::ops::create_dir(&resolved)?;
        Ok(resolved.to_string_lossy().into_owned())
    })
    .await
}

#[tauri::command]
pub async fn rename_path(
    state: State<'_, AppState>,
    from: String,
    to: String,
) -> CmdResult<String> {
    let from = state.resolve_inside_root(&from)?;
    let to = state.resolve_inside_root(&to)?;
    blocking(move || {
        saras_file_service::ops::rename(&from, &to)?;
        Ok(to.to_string_lossy().into_owned())
    })
    .await
}

#[tauri::command]
pub async fn delete_path(
    state: State<'_, AppState>,
    path: String,
    to_trash: bool,
) -> CmdResult<()> {
    let resolved = state.resolve_inside_root(&path)?;
    blocking(move || saras_file_service::ops::delete(&resolved, to_trash)).await
}

#[tauri::command]
pub async fn list_workspace_files(
    state: State<'_, AppState>,
    root: String,
    include_hidden: bool,
) -> CmdResult<FileIndex> {
    let resolved = state.resolve(&root)?;
    blocking(move || saras_workspace::list_files(&resolved, include_hidden, INDEX_LIMIT)).await
}
