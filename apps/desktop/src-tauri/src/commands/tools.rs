//! Developer utilities that need native code: hashing text and files.
//! Files are hashed by streaming, so their size does not matter.

use super::blocking;
use crate::error::CmdResult;
use crate::state::AppState;
use saras_core::CoreError;
use saras_tools::{hash_bytes, hash_reader, HashAlgorithm, HashResult};
use serde::Serialize;
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};
use ts_rs::TS;

/// Text larger than this is hashed as a file would be (the front-end
/// should not send it; the limit protects the IPC layer).
const MAX_TEXT: usize = 256 * 1024 * 1024;

#[derive(Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct HashProgress {
    pub done: f64,
    pub total: f64,
}

#[derive(Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FileHashes {
    pub path: String,
    pub size: f64,
    /// Empty when cancelled.
    pub hashes: Vec<HashResult>,
    pub cancelled: bool,
}

fn check(algorithms: &[HashAlgorithm]) -> CmdResult<()> {
    if algorithms.is_empty() || algorithms.len() > 8 {
        return Err(CoreError::InvalidInput("choose at least one hash algorithm".into()).into());
    }
    Ok(())
}

/// Hash UTF-8 text.
#[tauri::command]
pub async fn tools_hash_text(
    text: String,
    algorithms: Vec<HashAlgorithm>,
) -> CmdResult<Vec<HashResult>> {
    check(&algorithms)?;
    if text.len() > MAX_TEXT {
        return Err(CoreError::InvalidInput(
            "the text is too large to hash here; hash the file instead".into(),
        )
        .into());
    }
    blocking(move || Ok(hash_bytes(text.as_bytes(), &algorithms))).await
}

/// Hash a file the user opened (granted), reporting progress. `op_id`
/// lets `tools_cancel` stop it.
#[tauri::command]
pub async fn tools_hash_file(
    app: AppHandle,
    path: String,
    algorithms: Vec<HashAlgorithm>,
    op_id: u32,
    on_progress: Channel<HashProgress>,
) -> CmdResult<FileHashes> {
    check(&algorithms)?;
    let state = app.state::<AppState>();
    let resolved = state.resolve(&path)?;
    let cancel = state.begin_op(op_id);
    let app2 = app.clone();
    let result = blocking(move || {
        let file = std::fs::File::open(&resolved).map_err(|e| CoreError::io(&resolved, e))?;
        let total = file.metadata().map(|m| m.len()).unwrap_or(0) as f64;
        let mut last = Instant::now();
        let r = hash_reader(file, &algorithms, &cancel, |done| {
            if last.elapsed() >= Duration::from_millis(100) {
                last = Instant::now();
                let _ = on_progress.send(HashProgress {
                    done: done as f64,
                    total,
                });
            }
        })
        .map_err(|e| CoreError::io(&resolved, e))?;
        let path = resolved.to_string_lossy().into_owned();
        Ok(match r {
            Some((size, hashes)) => FileHashes {
                path,
                size: size as f64,
                hashes,
                cancelled: false,
            },
            None => FileHashes {
                path,
                size: 0.0,
                hashes: Vec::new(),
                cancelled: true,
            },
        })
    })
    .await;
    app2.state::<AppState>().end_op(op_id);
    result
}

/// Cancel a running hash.
#[tauri::command]
pub fn tools_cancel(app: AppHandle, op_id: u32) {
    app.state::<AppState>().cancel_op(op_id);
}
