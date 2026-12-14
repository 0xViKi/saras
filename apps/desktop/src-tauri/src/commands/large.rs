//! Large-file mode and byte-level inspection. Open large files are held
//! here by id; the webview asks for the lines it shows.

use super::blocking;
use crate::error::CmdResult;
use crate::state::AppState;
use saras_core::CoreError;
use saras_file_service::inspect::{self, FileInspection};
use saras_large_file::{
    IndexProgress, LargeFile, LargeFileInfo, LargeMatch, LargeSearchQuery, LargeSearchSummary,
    LineEditOutcome, LinesChunk,
};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::{Channel, Response};
use tauri::{AppHandle, Manager, State};
use ts_rs::TS;

/// One open large file and the channel its index progress goes to.
pub struct LargeSession {
    file: Mutex<LargeFile>,
    progress: Channel<IndexProgress>,
    /// Set to stop the running search or save.
    cancel: Mutex<Arc<AtomicBool>>,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LargeOpened {
    pub id: u32,
    pub info: LargeFileInfo,
}

#[derive(Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SaveProgress {
    #[ts(type = "number")]
    pub written: u64,
    #[ts(type = "number")]
    pub total: u64,
}

#[derive(Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LargeSearchBatch {
    pub matches: Vec<LargeMatch>,
    #[ts(type = "number")]
    pub lines_searched: u64,
}

fn session(state: &AppState, id: u32) -> Result<Arc<LargeSession>, CoreError> {
    state
        .large_session(id)
        .ok_or_else(|| CoreError::InvalidInput(format!("large file {id} is not open")))
}

fn poisoned<T>(_: T) -> CoreError {
    CoreError::Internal("large file state is unavailable".into())
}

fn fresh_cancel(s: &LargeSession) -> Arc<AtomicBool> {
    let flag = Arc::new(AtomicBool::new(false));
    if let Ok(mut c) = s.cancel.lock() {
        c.store(true, Ordering::Relaxed);
        *c = flag.clone();
    }
    flag
}

#[tauri::command]
pub async fn large_open(
    app: AppHandle,
    path: String,
    on_progress: Channel<IndexProgress>,
) -> CmdResult<LargeOpened> {
    let resolved = app.state::<AppState>().resolve(&path)?;
    let progress = on_progress.clone();
    let file = blocking(move || {
        LargeFile::open(&resolved, move |p| {
            let _ = progress.send(p);
        })
    })
    .await?;
    let info = file.info.clone();
    let id = app
        .state::<AppState>()
        .add_large_session(Arc::new(LargeSession {
            file: Mutex::new(file),
            progress: on_progress,
            cancel: Mutex::new(Arc::new(AtomicBool::new(false))),
        }));
    Ok(LargeOpened { id, info })
}

#[tauri::command]
pub async fn large_read(
    state: State<'_, AppState>,
    id: u32,
    start: u64,
    count: u64,
) -> CmdResult<LinesChunk> {
    let s = session(&state, id)?;
    blocking(move || s.file.lock().map_err(poisoned)?.read_lines(start, count)).await
}

#[tauri::command]
pub async fn large_replace(
    state: State<'_, AppState>,
    id: u32,
    start: u64,
    delete_count: u64,
    lines: Vec<String>,
) -> CmdResult<LineEditOutcome> {
    let s = session(&state, id)?;
    blocking(move || {
        s.file
            .lock()
            .map_err(poisoned)?
            .replace_lines(start, delete_count, lines)
    })
    .await
}

/// Save to the file, or to `target` (a granted path from the Save As dialog).
#[tauri::command]
pub async fn large_save(
    app: AppHandle,
    id: u32,
    target: Option<String>,
    on_progress: Channel<SaveProgress>,
) -> CmdResult<LargeFileInfo> {
    let state = app.state::<AppState>();
    let s = session(&state, id)?;
    let target = match target {
        Some(t) => Some(state.resolve(&t)?),
        None => None,
    };
    let cancel = fresh_cancel(&s);
    blocking(move || {
        let mut file = s.file.lock().map_err(poisoned)?;
        let reindex = s.progress.clone();
        let mut last = Instant::now();
        file.save(
            target.as_deref(),
            &cancel,
            |written, total| {
                if last.elapsed() > Duration::from_millis(100) {
                    last = Instant::now();
                    let _ = on_progress.send(SaveProgress { written, total });
                }
            },
            move |p| {
                let _ = reindex.send(p);
            },
        )?;
        Ok(file.info.clone())
    })
    .await
}

#[tauri::command]
pub async fn large_search(
    state: State<'_, AppState>,
    id: u32,
    query: LargeSearchQuery,
    on_event: Channel<LargeSearchBatch>,
) -> CmdResult<LargeSearchSummary> {
    let s = session(&state, id)?;
    let cancel = fresh_cancel(&s);
    blocking(move || {
        let snap = s.file.lock().map_err(poisoned)?.snapshot()?;
        saras_large_file::search(&snap, &query, &cancel, |matches, lines_searched| {
            let _ = on_event.send(LargeSearchBatch {
                matches,
                lines_searched,
            });
        })
    })
    .await
}

/// Stop the running search or save of a large file.
#[tauri::command]
pub fn large_cancel(state: State<'_, AppState>, id: u32) -> CmdResult<()> {
    if let Some(s) = state.large_session(id) {
        if let Ok(c) = s.cancel.lock() {
            c.store(true, Ordering::Relaxed);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn large_close(state: State<'_, AppState>, id: u32) -> CmdResult<()> {
    if let Some(s) = state.remove_large_session(id) {
        if let Ok(c) = s.cancel.lock() {
            c.store(true, Ordering::Relaxed);
        }
    }
    Ok(())
}

/// Raw bytes of a file range, returned as an ArrayBuffer.
#[tauri::command]
pub async fn read_bytes(
    state: State<'_, AppState>,
    path: String,
    offset: u64,
    length: u64,
) -> CmdResult<Response> {
    let p = state.resolve(&path)?;
    let bytes = blocking(move || inspect::read_bytes(&p, offset, length)).await?;
    Ok(Response::new(bytes))
}

#[tauri::command]
pub async fn inspect_file(state: State<'_, AppState>, path: String) -> CmdResult<FileInspection> {
    let p = state.resolve(&path)?;
    blocking(move || inspect::inspect(&p, &AtomicBool::new(false))).await
}
