use super::blocking;
use crate::error::CmdResult;
use crate::state::AppState;
use saras_core::CoreError;
use saras_persistence::{RecentKind, RecentPath, RecoveryEntry};
use serde_json::Value;
use tauri::State;

fn check_scope(scope: &str) -> Result<(), CoreError> {
    // "native:" scopes hold decisions only native code may write.
    if scope.is_empty() || scope.len() > 4096 || scope.starts_with("native:") {
        return Err(CoreError::InvalidInput("invalid settings scope".into()));
    }
    Ok(())
}

#[tauri::command]
pub async fn get_settings(state: State<'_, AppState>, scope: String) -> CmdResult<Option<Value>> {
    check_scope(&scope)?;
    let store = state.store.clone();
    blocking(move || store.settings(&scope)).await
}

#[tauri::command]
pub async fn put_settings(
    state: State<'_, AppState>,
    scope: String,
    value: Value,
) -> CmdResult<()> {
    check_scope(&scope)?;
    let store = state.store.clone();
    blocking(move || store.put_settings(&scope, &value)).await
}

#[tauri::command]
pub async fn save_session(state: State<'_, AppState>, session: Value) -> CmdResult<()> {
    let store = state.store.clone();
    blocking(move || store.save_session(&session)).await
}

#[tauri::command]
pub async fn list_recent(
    state: State<'_, AppState>,
    kind: RecentKind,
    limit: Option<usize>,
) -> CmdResult<Vec<RecentPath>> {
    let store = state.store.clone();
    blocking(move || store.recent(kind, limit.unwrap_or(30).min(100))).await
}

#[tauri::command]
pub async fn remove_recent(state: State<'_, AppState>, path: String) -> CmdResult<()> {
    let store = state.store.clone();
    blocking(move || store.remove_recent(&path)).await
}

#[tauri::command]
pub async fn put_recovery(state: State<'_, AppState>, entry: RecoveryEntry) -> CmdResult<()> {
    let store = state.store.clone();
    blocking(move || store.put_recovery(&entry)).await
}

#[tauri::command]
pub async fn delete_recovery(state: State<'_, AppState>, doc_id: String) -> CmdResult<()> {
    let store = state.store.clone();
    blocking(move || store.delete_recovery(&doc_id)).await
}
