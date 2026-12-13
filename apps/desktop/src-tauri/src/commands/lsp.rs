//! Language servers. A server is started only by an explicit front-end
//! request (a user action, or the user's auto-start setting). Its program
//! is resolved here: an absolute path, or a bare name found on PATH, never
//! a path relative to the project.

use super::blocking;
use crate::error::CmdResult;
use crate::state::AppState;
use saras_core::CoreError;
use saras_lsp::{resolve_program, LspEvent, ResolvedProgram};
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::State;

/// Which of these server commands exist on this machine.
#[tauri::command]
pub async fn lsp_resolve(commands: Vec<String>) -> CmdResult<Vec<ResolvedProgram>> {
    if commands.len() > 200 {
        return Err(CoreError::InvalidInput("too many commands".into()).into());
    }
    blocking(move || {
        Ok(commands
            .into_iter()
            .filter_map(|c| {
                resolve_program(&c).map(|p| ResolvedProgram {
                    command: c,
                    path: p.to_string_lossy().into_owned(),
                })
            })
            .collect())
    })
    .await
}

#[tauri::command]
pub async fn lsp_start(
    state: State<'_, AppState>,
    command: String,
    args: Vec<String>,
    root: String,
    on_event: Channel<LspEvent>,
) -> CmdResult<u32> {
    let cwd = state.resolve(&root)?;
    if !cwd.is_dir() {
        return Err(CoreError::InvalidPath(format!("{root} is not a folder")).into());
    }
    let program = resolve_program(&command).ok_or_else(|| {
        CoreError::Unavailable(format!(
            "the language server {command} was not found; install it or give the full path to it in Settings"
        ))
    })?;
    let id = state.lsp.spawn(&program, &args, &cwd, move |e| {
        let _ = on_event.send(e);
    })?;
    Ok(id)
}

#[tauri::command]
pub async fn lsp_send(state: State<'_, AppState>, id: u32, message: String) -> CmdResult<()> {
    state.lsp.send(id, &message)?;
    Ok(())
}

#[tauri::command]
pub async fn lsp_stop(state: State<'_, AppState>, id: u32) -> CmdResult<()> {
    state.lsp.stop(id, Duration::from_secs(2));
    Ok(())
}

#[tauri::command]
pub async fn lsp_log(state: State<'_, AppState>, id: u32) -> CmdResult<String> {
    Ok(state.lsp.log(id)?)
}
