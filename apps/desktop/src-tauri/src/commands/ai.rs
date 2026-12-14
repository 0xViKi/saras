//! AI assistant: provider keys in the OS credential store, and chat
//! requests made natively so keys never reach the webview.
//!
//! The UI sends the provider configuration and the messages (including
//! any context the user attached). The key is looked up here, and only if
//! it was saved for the same endpoint origin (see `saras-secrets`).

use super::blocking;
use crate::error::CmdResult;
use crate::state::AppState;
use saras_ai::{AiError, AiErrorKind, Cancel, ChatEvent, ChatMessage, ChatOutcome, ProviderConfig};
use saras_core::CoreError;
use saras_secrets::{KeyLocation, KeyStatus, KeychainStatus, SecretError};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};
use ts_rs::TS;

/// Running chat requests by id.
#[derive(Default)]
pub struct AiRequests(Mutex<HashMap<u32, Cancel>>);

/// A chat either finishes (possibly cancelled) or fails with a provider
/// error the UI can explain.
#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase", tag = "status")]
#[ts(export)]
pub enum AiReply {
    Done { outcome: ChatOutcome },
    Failed { error: AiError },
}

fn secret_err(e: SecretError) -> CoreError {
    match e {
        SecretError::Unavailable(_) => CoreError::Unavailable(e.to_string()),
        SecretError::Invalid(m) => CoreError::InvalidInput(m),
        other => CoreError::Tool(other.to_string()),
    }
}

/// Whether the OS credential store works.
#[tauri::command]
pub async fn ai_keychain_status(app: AppHandle) -> CmdResult<KeychainStatus> {
    blocking(move || Ok(app.state::<AppState>().secrets.keychain_status())).await
}

/// Where the key for `provider` is kept, and for which origin. Never the key.
#[tauri::command]
pub async fn ai_key_status(app: AppHandle, provider: String) -> CmdResult<KeyStatus> {
    blocking(move || {
        app.state::<AppState>()
            .secrets
            .status(&provider)
            .map_err(secret_err)
    })
    .await
}

/// Save a key for `provider`, bound to the origin of `endpoint`.
#[tauri::command]
pub async fn ai_set_key(
    app: AppHandle,
    provider: String,
    endpoint: String,
    key: String,
    location: KeyLocation,
) -> CmdResult<KeyStatus> {
    blocking(move || {
        let s = &app.state::<AppState>().secrets;
        s.set(&provider, &endpoint, &key, location)
            .map_err(secret_err)?;
        s.status(&provider).map_err(secret_err)
    })
    .await
}

#[tauri::command]
pub async fn ai_delete_key(app: AppHandle, provider: String) -> CmdResult<()> {
    blocking(move || {
        app.state::<AppState>()
            .secrets
            .delete(&provider)
            .map_err(secret_err)
    })
    .await
}

async fn key_for(
    app: &AppHandle,
    provider: &str,
    config: &ProviderConfig,
) -> Result<Option<String>, AiError> {
    let app = app.clone();
    let provider = provider.to_string();
    let endpoint = config.base();
    let r = tauri::async_runtime::spawn_blocking(move || {
        app.state::<AppState>()
            .secrets
            .key_for(&provider, &endpoint)
    })
    .await
    .map_err(|e| AiError::new(AiErrorKind::Config, format!("could not read the key: {e}")))?;
    r.map_err(|e| AiError::new(AiErrorKind::Config, e.to_string()))
}

/// Send a chat. Deltas stream through `on_event`; `ai_cancel(request_id)`
/// stops it.
#[tauri::command]
pub async fn ai_chat(
    app: AppHandle,
    provider: String,
    config: ProviderConfig,
    messages: Vec<ChatMessage>,
    request_id: u32,
    on_event: Channel<ChatEvent>,
) -> CmdResult<AiReply> {
    let key = match key_for(&app, &provider, &config).await {
        Ok(k) => k,
        Err(error) => return Ok(AiReply::Failed { error }),
    };
    let cancel = Cancel::new();
    {
        let state = app.state::<AppState>();
        let mut map = state.ai.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(prev) = map.insert(request_id, cancel.clone()) {
            prev.cancel();
        }
    }
    tracing::info!(provider = %provider, kind = ?config.kind, model = %config.model, messages = messages.len(), "AI request");
    let result = saras_ai::chat(&config, &messages, key.as_deref(), &cancel, |e| {
        let _ = on_event.send(e);
    })
    .await;
    app.state::<AppState>()
        .ai
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&request_id);
    Ok(match result {
        Ok(outcome) => AiReply::Done { outcome },
        Err(error) => {
            tracing::warn!(provider = %provider, kind = ?error.kind, status = ?error.status, "AI request failed");
            AiReply::Failed { error }
        }
    })
}

#[tauri::command]
pub fn ai_cancel(app: AppHandle, request_id: u32) {
    if let Some(c) = app
        .state::<AppState>()
        .ai
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&request_id)
    {
        c.cancel();
    }
}

/// Models offered by the provider.
#[tauri::command]
pub async fn ai_list_models(
    app: AppHandle,
    provider: String,
    config: ProviderConfig,
) -> CmdResult<Result<Vec<String>, AiError>> {
    let key = match key_for(&app, &provider, &config).await {
        Ok(k) => k,
        Err(e) => return Ok(Err(e)),
    };
    Ok(saras_ai::list_models(&config, key.as_deref()).await)
}
