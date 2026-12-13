//! Local application metadata in SQLite.
//!
//! Holds preferences, recent paths, the last session and unsaved-buffer
//! recovery data. Ordinary documents stay in their own files; only buffers
//! with unsaved changes are copied here, and only until they are saved.

mod migrate;
mod store;

pub use store::{RecentKind, RecentPath, RecoveryEntry, Store};
