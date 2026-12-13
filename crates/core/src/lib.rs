//! Shared domain types for Saras.
//!
//! This crate has no I/O. It defines the vocabulary (encodings, line endings,
//! file metadata, errors) that the service crates and the desktop/server
//! front-ends exchange. Types that cross the IPC boundary derive `ts_rs::TS`
//! so the TypeScript contract in `packages/shared-types` is generated, not
//! hand-maintained.

pub mod error;
pub mod fs;
pub mod text;

pub use error::{CoreError, CoreResult, ErrorKind};
pub use fs::{DirEntry, EntryKind, FileStamp};
pub use text::{LineEnding, TextEncoding};
