//! Integrated terminal: finds the shells installed on this machine and runs
//! them in pseudo-terminals (ConPTY on Windows, a Unix PTY on Linux).
//!
//! Output is decoded as UTF-8 incrementally, so a character split across two
//! reads is never mangled, and handed to a callback; the desktop shell
//! forwards it to the UI over a Tauri channel. Nothing here starts a process
//! on its own: every session begins with an explicit `spawn` call.

mod session;
mod shells;
mod utf8;

pub use session::{SpawnOptions, TerminalExit, TerminalManager};
pub use shells::{detect_shells, find_in_path, ShellProfile};
pub use utf8::Utf8Stream;
