use super::blocking;
use crate::error::CmdResult;
use crate::state::AppState;
use saras_core::{CoreError, FileStamp, TextEncoding};
use saras_file_service::{ReadOptions, TextDocument, WriteRequest};
use std::path::PathBuf;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

/// Native "Open File" dialog. Chosen files are granted and returned.
#[tauri::command]
pub async fn open_file_dialog(app: AppHandle) -> CmdResult<Vec<String>> {
    let picked = app
        .dialog()
        .file()
        .set_title("Open File")
        .blocking_pick_files();
    let state = app.state::<AppState>();
    let mut out = Vec::new();
    for fp in picked.unwrap_or_default() {
        let path = fp
            .into_path()
            .map_err(|e| CoreError::InvalidPath(e.to_string()))?;
        out.push(state.grant_file(&path)?.to_string_lossy().into_owned());
    }
    Ok(out)
}

/// Native "Save As" dialog. The chosen path is granted and returned; the
/// front-end then writes to it with `write_text_file`.
#[tauri::command]
pub async fn save_as_dialog(
    app: AppHandle,
    suggested_name: Option<String>,
    directory: Option<String>,
) -> CmdResult<Option<String>> {
    let mut dialog = app.dialog().file().set_title("Save As");
    if let Some(name) = suggested_name.filter(|n| !n.is_empty() && n.len() < 256) {
        dialog = dialog.set_file_name(name);
    }
    if let Some(dir) = directory
        .map(PathBuf::from)
        .filter(|d| d.is_absolute() && d.is_dir())
    {
        dialog = dialog.set_directory(dir);
    }
    let Some(fp) = dialog.blocking_save_file() else {
        return Ok(None);
    };
    let path = fp
        .into_path()
        .map_err(|e| CoreError::InvalidPath(e.to_string()))?;
    let granted = app.state::<AppState>().grant_file(&path)?;
    Ok(Some(granted.to_string_lossy().into_owned()))
}

#[tauri::command]
pub async fn read_text_file(
    state: State<'_, AppState>,
    path: String,
    encoding: Option<TextEncoding>,
    max_bytes: Option<u64>,
) -> CmdResult<TextDocument> {
    let resolved = state.resolve(&path)?;
    let mut opts = ReadOptions {
        force_encoding: encoding,
        ..ReadOptions::default()
    };
    if let Some(max) = max_bytes {
        opts.max_bytes = max.min(opts.max_bytes * 8);
    }
    blocking(move || saras_file_service::read_text(&resolved, opts)).await
}

#[tauri::command]
pub async fn write_text_file(
    state: State<'_, AppState>,
    path: String,
    request: WriteRequest,
) -> CmdResult<FileStamp> {
    let resolved = state.resolve(&path)?;
    blocking(move || saras_file_service::write_text(&resolved, &request)).await
}

/// Current stamp of a file, or `None` if it no longer exists.
#[tauri::command]
pub async fn stat_file(state: State<'_, AppState>, path: String) -> CmdResult<Option<FileStamp>> {
    let resolved = state.resolve(&path)?;
    blocking(move || match saras_file_service::stamp(&resolved) {
        Ok(s) => Ok(Some(s)),
        Err(CoreError::NotFound(_)) => Ok(None),
        Err(e) => Err(e),
    })
    .await
}
