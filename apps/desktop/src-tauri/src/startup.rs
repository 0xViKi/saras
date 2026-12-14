//! Files and folders named on the command line (`saras notes.md src/`).
//!
//! Each path is granted through the same access registry calls as the Open
//! File and Open Folder dialogs ([`AppState::grant_file`] and
//! [`AppState::grant_folder`]): naming a path when starting Saras is the
//! user's choice, just like picking it in a dialog. Paths that do not exist
//! are refused, as a dialog would not return them. Nothing is executed.

use crate::state::{AppState, DroppedPath};
use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// What the command line asked to open, after access checks.
#[derive(Debug, Default, Clone, serde::Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct StartupPaths {
    /// Granted paths, in command-line order.
    pub paths: Vec<DroppedPath>,
    /// Arguments that could not be opened, with the reason.
    pub refused: Vec<RefusedPath>,
}

#[derive(Debug, Clone, serde::Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RefusedPath {
    pub path: String,
    pub reason: String,
}

/// Turn the program arguments (without the program name) into paths.
/// Options (`-x`, `--x`) are ignored unless they follow `--`; relative
/// paths are taken from `cwd`.
pub fn parse_args(args: impl IntoIterator<Item = OsString>, cwd: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut only_paths = false;
    for arg in args {
        if !only_paths {
            if arg == "--" {
                only_paths = true;
                continue;
            }
            if arg.to_string_lossy().starts_with('-') {
                tracing::warn!("ignoring unknown command-line option");
                continue;
            }
        }
        if arg.is_empty() {
            continue;
        }
        let p = PathBuf::from(arg);
        out.push(if p.is_absolute() { p } else { cwd.join(p) });
    }
    out
}

/// Grant the given paths (see the module docs).
pub fn grant(state: &AppState, paths: &[PathBuf]) -> StartupPaths {
    let mut result = StartupPaths::default();
    for p in paths {
        let shown = p.to_string_lossy().into_owned();
        let granted = match std::fs::metadata(p) {
            Ok(m) if m.is_dir() => state.grant_folder(p).map(|c| (c, true)),
            Ok(_) => state.grant_file(p).map(|c| (c, false)),
            Err(e) => {
                let reason = if e.kind() == std::io::ErrorKind::NotFound {
                    "not found".to_string()
                } else {
                    e.to_string()
                };
                result.refused.push(RefusedPath {
                    path: shown,
                    reason,
                });
                continue;
            }
        };
        match granted {
            Ok((path, is_directory)) => result.paths.push(DroppedPath {
                path: path.to_string_lossy().into_owned(),
                is_directory,
            }),
            Err(e) => result.refused.push(RefusedPath {
                path: shown,
                reason: e.to_string(),
            }),
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use saras_core::ErrorKind;
    use saras_persistence::Store;

    fn os(v: &[&str]) -> Vec<OsString> {
        v.iter().map(OsString::from).collect()
    }

    #[test]
    fn parses_relative_paths_and_skips_options() {
        let cwd = Path::new("/work");
        let got = parse_args(
            os(&["a.txt", "--verbose", "/abs/b.md", "", "--", "-dash.txt"]),
            cwd,
        );
        assert_eq!(
            got,
            vec![
                PathBuf::from("/work/a.txt"),
                PathBuf::from("/abs/b.md"),
                PathBuf::from("/work/-dash.txt")
            ]
        );
    }

    #[test]
    fn grants_existing_paths_only_and_resolves_them() {
        let d = tempfile::tempdir().unwrap();
        let file = d.path().join("a.txt");
        let dir = d.path().join("proj");
        std::fs::write(&file, "a").unwrap();
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(d.path().join("other.txt"), "o").unwrap();
        let state = AppState::with_store(Store::open_in_memory().unwrap());

        let r = grant(
            &state,
            &[file.clone(), dir.clone(), d.path().join("missing.txt")],
        );
        assert_eq!(r.paths.len(), 2);
        assert!(!r.paths[0].is_directory && r.paths[1].is_directory);
        assert_eq!(r.refused.len(), 1);
        assert_eq!(r.refused[0].reason, "not found");

        // Granted exactly like the dialogs: the file, and the folder's
        // contents, but nothing else.
        assert!(state.resolve(&r.paths[0].path).is_ok());
        let inside = Path::new(&r.paths[1].path).join("new.txt");
        assert!(state.resolve(inside.to_str().unwrap()).is_ok());
        let other = d.path().join("other.txt");
        assert_eq!(
            state.resolve(other.to_str().unwrap()).unwrap_err().kind(),
            ErrorKind::AccessNotGranted
        );
        // And remembered in the recent lists, as the dialogs do.
        assert_eq!(
            state
                .store
                .recent(saras_persistence::RecentKind::File, 10)
                .unwrap()
                .len(),
            1
        );
    }
}
