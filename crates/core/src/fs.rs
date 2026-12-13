use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum EntryKind {
    File,
    Directory,
    Symlink,
}

/// One child of a directory, as listed for the explorer.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub kind: EntryKind,
    /// Dot-files on all platforms, plus the hidden attribute on Windows.
    pub hidden: bool,
    #[ts(type = "number")]
    pub size: u64,
}

/// Cheap fingerprint of a file on disk, used to detect external changes
/// between open and save without hashing the content.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FileStamp {
    /// Modification time in milliseconds since the Unix epoch.
    #[ts(type = "number")]
    pub modified_ms: i64,
    #[ts(type = "number")]
    pub size: u64,
}
