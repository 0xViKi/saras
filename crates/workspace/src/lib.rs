//! Services scoped to an open workspace folder.
//!
//! * [`watch`]: debounced filesystem change notifications, so the explorer
//!   and open editors notice edits made by other programs.
//! * [`index`]: a gitignore-aware file listing for quick open.

pub mod index;
pub mod watch;

pub use index::{list_files, FileIndex};
pub use watch::{ChangeBatch, WorkspaceWatcher};
