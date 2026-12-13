use saras_core::{CoreError, ErrorKind};
use serde::Serialize;
use ts_rs::TS;

/// The error shape every command rejects with. `kind` is stable and safe to
/// branch on; `message` is for display.
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CommandError {
    pub kind: ErrorKind,
    pub message: String,
}

impl From<CoreError> for CommandError {
    fn from(e: CoreError) -> Self {
        if matches!(
            e.kind(),
            ErrorKind::Internal | ErrorKind::Database | ErrorKind::Io
        ) {
            tracing::error!(error = %e, "command failed");
        } else {
            tracing::debug!(error = %e, "command refused");
        }
        Self {
            kind: e.kind(),
            message: e.to_string(),
        }
    }
}

pub type CmdResult<T> = Result<T, CommandError>;
