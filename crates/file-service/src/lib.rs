//! Native file handling for Saras.
//!
//! * [`access`]: the grant registry. The webview can only name paths the user
//!   has chosen (through a native dialog, a workspace folder, a drop or the
//!   restored session). Every command resolves its path through it.
//! * [`detect`]: encoding, BOM, binary and line-ending detection.
//! * [`text`]: reading a file into an editor-ready string and writing it back
//!   with the original encoding, BOM and line endings.
//! * [`atomic`]: crash-safe replacement of a file's contents.
//! * [`ops`]: directory listing and create/rename/delete.

pub mod access;
pub mod atomic;
pub mod detect;
pub mod inspect;
pub mod ops;
pub mod text;

pub use access::AccessRegistry;
pub use text::{read_text, write_text, ReadOptions, TextDocument, WriteRequest};

use saras_core::{CoreError, CoreResult, FileStamp};
use std::path::Path;
use std::time::UNIX_EPOCH;

/// Fingerprint the file at `path` (size and modification time).
pub fn stamp(path: &Path) -> CoreResult<FileStamp> {
    let meta = std::fs::metadata(path).map_err(|e| CoreError::io(path, e))?;
    Ok(stamp_from_metadata(&meta))
}

pub(crate) fn stamp_from_metadata(meta: &std::fs::Metadata) -> FileStamp {
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0);
    FileStamp {
        modified_ms,
        size: meta.len(),
    }
}
