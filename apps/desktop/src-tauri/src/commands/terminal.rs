//! Integrated terminal. A shell starts only when the user opens a terminal;
//! its output streams to the webview over a channel.

use super::blocking;
use crate::error::CmdResult;
use crate::state::AppState;
use saras_core::CoreError;
use saras_terminal::{detect_shells, ShellProfile, SpawnOptions, TerminalExit};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::ipc::Channel;
use tauri::State;
use ts_rs::TS;

#[derive(Clone, Serialize, TS)]
#[serde(rename_all = "camelCase", tag = "kind")]
#[ts(export)]
pub enum TerminalEvent {
    Data { data: String },
    Exit { exit: TerminalExit },
}

/// Which shell to start: a detected one by id, or a custom program.
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TerminalSpawn {
    /// Id of a detected shell; ignored when `program` is set.
    pub shell: Option<String>,
    /// Absolute path of a custom shell executable.
    pub program: Option<String>,
    pub args: Option<Vec<String>>,
    /// Working directory: a granted folder. The home folder if omitted.
    pub cwd: Option<String>,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TerminalInfo {
    pub id: u32,
    pub name: String,
    pub program: String,
    pub cwd: Option<String>,
}

#[tauri::command]
pub async fn list_shells() -> CmdResult<Vec<ShellProfile>> {
    blocking(|| Ok(detect_shells())).await
}

fn choose_program(req: &TerminalSpawn) -> Result<(String, String, Vec<String>), CoreError> {
    if let Some(program) = req.program.as_deref().filter(|p| !p.trim().is_empty()) {
        let path = Path::new(program.trim());
        if !path.is_absolute() || !path.is_file() {
            return Err(CoreError::InvalidInput(format!(
                "the shell {program} was not found; give the full path to an executable"
            )));
        }
        let name = path
            .file_stem()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| program.to_string());
        return Ok((
            name,
            program.trim().to_string(),
            req.args.clone().unwrap_or_default(),
        ));
    }
    let shells = detect_shells();
    let shell = match req.shell.as_deref() {
        Some(id) => shells.iter().find(|s| s.id == id),
        None => shells.iter().find(|s| s.is_default),
    }
    .or_else(|| shells.first())
    .ok_or_else(|| CoreError::InvalidInput("no shell was found on this system".into()))?;
    let args = req.args.clone().unwrap_or_else(|| shell.args.clone());
    Ok((shell.name.clone(), shell.path.clone(), args))
}

#[tauri::command]
pub async fn terminal_spawn(
    state: State<'_, AppState>,
    request: TerminalSpawn,
    on_event: Channel<TerminalEvent>,
) -> CmdResult<TerminalInfo> {
    let (name, program, args) = choose_program(&request)?;
    let cwd: Option<PathBuf> = match request.cwd.as_deref() {
        Some(raw) => {
            let p = state.resolve(raw)?;
            if !p.is_dir() {
                return Err(
                    CoreError::InvalidInput(format!("{} is not a folder", p.display())).into(),
                );
            }
            Some(p)
        }
        None => None,
    };
    let data_channel = on_event.clone();
    let id = state.terminals.spawn(
        SpawnOptions {
            program: program.clone(),
            args,
            cwd: cwd.clone(),
            env: Vec::new(),
            cols: request.cols,
            rows: request.rows,
        },
        move |data| {
            let _ = data_channel.send(TerminalEvent::Data { data });
        },
        move |exit| {
            let _ = on_event.send(TerminalEvent::Exit { exit });
        },
    )?;
    tracing::info!(id, program = %program, "terminal started");
    Ok(TerminalInfo {
        id,
        name,
        program,
        cwd: cwd.map(|p| p.to_string_lossy().into_owned()),
    })
}

#[tauri::command]
pub fn terminal_write(state: State<'_, AppState>, id: u32, data: String) -> CmdResult<()> {
    Ok(state.terminals.write(id, &data)?)
}

#[tauri::command]
pub fn terminal_resize(state: State<'_, AppState>, id: u32, cols: u16, rows: u16) -> CmdResult<()> {
    Ok(state.terminals.resize(id, cols, rows)?)
}

#[tauri::command]
pub fn terminal_kill(state: State<'_, AppState>, id: u32) -> CmdResult<()> {
    Ok(state.terminals.kill(id)?)
}
