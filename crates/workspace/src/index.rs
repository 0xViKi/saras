use ignore::WalkBuilder;
use saras_core::{CoreError, CoreResult};
use serde::Serialize;
use std::path::Path;
use ts_rs::TS;

/// Files under a workspace root, as paths relative to it with `/`
/// separators on every platform.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FileIndex {
    pub root: String,
    pub files: Vec<String>,
    /// `limit` was reached before the walk finished.
    pub truncated: bool,
}

/// Walk `root`, honouring `.gitignore`, `.ignore` and global Git excludes,
/// and skipping the `.git` folder. Hidden files are included only if
/// `include_hidden` is set. Stops after `limit` files.
pub fn list_files(root: &Path, include_hidden: bool, limit: usize) -> CoreResult<FileIndex> {
    if !root.is_dir() {
        return Err(CoreError::InvalidPath(format!(
            "{} is not a directory",
            root.display()
        )));
    }
    let walker = WalkBuilder::new(root)
        .hidden(!include_hidden)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .require_git(false)
        .follow_links(false)
        .filter_entry(|e| e.file_name() != ".git")
        .build();
    let mut files = Vec::new();
    let mut truncated = false;
    for entry in walker {
        let Ok(entry) = entry else { continue };
        if !entry.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        if files.len() >= limit {
            truncated = true;
            break;
        }
        if let Ok(rel) = entry.path().strip_prefix(root) {
            let rel = rel.to_string_lossy();
            files.push(if cfg!(windows) {
                rel.replace('\\', "/")
            } else {
                rel.into_owned()
            });
        }
    }
    files.sort_unstable();
    Ok(FileIndex {
        root: root.to_string_lossy().into_owned(),
        files,
        truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn honours_gitignore_and_hidden() {
        let d = tempfile::tempdir().unwrap();
        let r = d.path();
        fs::create_dir_all(r.join("src")).unwrap();
        fs::create_dir_all(r.join("target/debug")).unwrap();
        fs::create_dir_all(r.join(".git")).unwrap();
        fs::write(r.join(".gitignore"), "target/\n*.log\n").unwrap();
        fs::write(r.join("src/main.rs"), "").unwrap();
        fs::write(r.join("target/debug/app"), "").unwrap();
        fs::write(r.join("debug.log"), "").unwrap();
        fs::write(r.join(".env"), "").unwrap();
        fs::write(r.join(".git/HEAD"), "").unwrap();

        let idx = list_files(r, false, 100).unwrap();
        assert_eq!(idx.files, ["src/main.rs"]);
        let idx = list_files(r, true, 100).unwrap();
        assert_eq!(idx.files, [".env", ".gitignore", "src/main.rs"]);
    }

    #[test]
    fn respects_limit() {
        let d = tempfile::tempdir().unwrap();
        for i in 0..10 {
            fs::write(d.path().join(format!("f{i}")), "").unwrap();
        }
        let idx = list_files(d.path(), false, 3).unwrap();
        assert_eq!(idx.files.len(), 3);
        assert!(idx.truncated);
    }
}
