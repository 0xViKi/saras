//! Directory listing and structural operations (create, rename, delete).
//! Callers are expected to have resolved paths through [`crate::AccessRegistry`].

use saras_core::{CoreError, CoreResult, DirEntry, EntryKind};
use std::fs;
use std::path::Path;

/// List the direct children of `dir`: directories first, then files, each
/// group sorted case-insensitively with numeric runs compared by value.
pub fn list_dir(dir: &Path) -> CoreResult<Vec<DirEntry>> {
    let mut out = Vec::new();
    for entry in fs::read_dir(dir).map_err(|e| CoreError::io(dir, e))? {
        let entry = match entry {
            Ok(e) => e,
            Err(e) => {
                tracing::debug!(dir = %dir.display(), error = %e, "skipping unreadable entry");
                continue;
            }
        };
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        let Ok(link_meta) = entry.metadata() else {
            continue;
        };
        let kind = if link_meta.file_type().is_symlink() {
            // Classify a symlink by what it points to, so linked folders
            // expand like folders. Broken links stay `Symlink`.
            match fs::metadata(&path) {
                Ok(m) if m.is_dir() => EntryKind::Directory,
                Ok(_) => EntryKind::File,
                Err(_) => EntryKind::Symlink,
            }
        } else if link_meta.is_dir() {
            EntryKind::Directory
        } else {
            EntryKind::File
        };
        out.push(DirEntry {
            hidden: is_hidden(&name, &link_meta),
            path: path.to_string_lossy().into_owned(),
            size: if kind == EntryKind::File {
                link_meta.len()
            } else {
                0
            },
            name,
            kind,
        });
    }
    out.sort_by(|a, b| {
        let dir_a = a.kind == EntryKind::Directory;
        let dir_b = b.kind == EntryKind::Directory;
        dir_b
            .cmp(&dir_a)
            .then_with(|| natural_cmp(&a.name, &b.name))
    });
    Ok(out)
}

fn is_hidden(name: &str, meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
        if meta.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0 {
            return true;
        }
    }
    #[cfg(not(windows))]
    let _ = meta;
    name.starts_with('.')
}

/// Case-insensitive comparison that orders "file2" before "file10".
pub fn natural_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    let (mut ai, mut bi) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (ai.peek().copied(), bi.peek().copied()) {
            (None, None) => return a.cmp(b),
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(x), Some(y)) if x.is_ascii_digit() && y.is_ascii_digit() => {
                let na = take_number(&mut ai);
                let nb = take_number(&mut bi);
                let ord = na
                    .trim_start_matches('0')
                    .len()
                    .cmp(&nb.trim_start_matches('0').len())
                    .then_with(|| na.trim_start_matches('0').cmp(nb.trim_start_matches('0')));
                if ord != Ordering::Equal {
                    return ord;
                }
            }
            (Some(x), Some(y)) => {
                let ord = x.to_lowercase().cmp(y.to_lowercase());
                if ord != Ordering::Equal {
                    return ord;
                }
                ai.next();
                bi.next();
            }
        }
    }
}

fn take_number(it: &mut std::iter::Peekable<std::str::Chars<'_>>) -> String {
    let mut s = String::new();
    while let Some(c) = it.peek().copied().filter(char::is_ascii_digit) {
        s.push(c);
        it.next();
    }
    s
}

pub fn create_file(path: &Path) -> CoreResult<()> {
    validate_name(path)?;
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map(|_| ())
        .map_err(|e| CoreError::io(path, e))
}

pub fn create_dir(path: &Path) -> CoreResult<()> {
    validate_name(path)?;
    fs::create_dir(path).map_err(|e| CoreError::io(path, e))
}

/// Rename or move. Refuses to replace an existing destination, and refuses
/// to move a directory into itself.
pub fn rename(from: &Path, to: &Path) -> CoreResult<()> {
    validate_name(to)?;
    if !from.exists() {
        return Err(CoreError::NotFound(from.to_path_buf()));
    }
    if to.starts_with(from) && to != from {
        return Err(CoreError::InvalidInput(
            "cannot move a folder into itself".into(),
        ));
    }
    // A case-only rename on a case-insensitive filesystem reports that the
    // destination exists, but it is the same file.
    let same_file = to.to_string_lossy().to_lowercase() == from.to_string_lossy().to_lowercase();
    if to.exists() && !same_file {
        return Err(CoreError::AlreadyExists(to.to_path_buf()));
    }
    fs::rename(from, to).map_err(|e| CoreError::io(from, e))
}

/// Delete a file or directory. With `to_trash`, moves it to the operating
/// system's recycle bin instead, so it can be restored.
pub fn delete(path: &Path, to_trash: bool) -> CoreResult<()> {
    let meta = fs::symlink_metadata(path).map_err(|e| CoreError::io(path, e))?;
    if to_trash {
        return trash::delete(path).map_err(|e| CoreError::Io {
            path: path.to_path_buf(),
            source: std::io::Error::other(e.to_string()),
        });
    }
    if meta.is_dir() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    }
    .map_err(|e| CoreError::io(path, e))
}

/// Reject file names that are invalid or dangerous on either platform, so a
/// workspace created on Linux stays usable on Windows.
fn validate_name(path: &Path) -> CoreResult<()> {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| CoreError::InvalidPath("missing or non-UTF-8 file name".into()))?;
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return Err(CoreError::InvalidPath(format!(
            "'{name}' is not a valid name"
        )));
    }
    if let Some(c) = name
        .chars()
        .find(|c| r#"<>:"/\|?*"#.contains(*c) || c.is_control())
    {
        return Err(CoreError::InvalidPath(format!(
            "'{name}' contains the character {c:?}"
        )));
    }
    if name.ends_with(['.', ' ']) {
        return Err(CoreError::InvalidPath(format!(
            "'{name}' ends with a dot or space"
        )));
    }
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    const RESERVED: [&str; 22] = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
        "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    if RESERVED.contains(&stem.as_str()) {
        return Err(CoreError::InvalidPath(format!(
            "'{name}' is a reserved name on Windows"
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use saras_core::ErrorKind;

    #[test]
    fn lists_dirs_first_in_natural_order() {
        let d = tempfile::tempdir().unwrap();
        for f in ["file10.txt", "file2.txt", "B.txt", ".hidden"] {
            fs::write(d.path().join(f), "").unwrap();
        }
        fs::create_dir(d.path().join("zdir")).unwrap();
        let names: Vec<_> = list_dir(d.path())
            .unwrap()
            .into_iter()
            .map(|e| e.name)
            .collect();
        assert_eq!(
            names,
            ["zdir", ".hidden", "B.txt", "file2.txt", "file10.txt"]
        );
        let hidden = list_dir(d.path())
            .unwrap()
            .into_iter()
            .find(|e| e.name == ".hidden");
        assert!(hidden.unwrap().hidden);
    }

    #[test]
    fn create_rename_delete() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("a.txt");
        create_file(&f).unwrap();
        assert_eq!(
            create_file(&f).unwrap_err().kind(),
            ErrorKind::AlreadyExists
        );
        let sub = d.path().join("sub");
        create_dir(&sub).unwrap();
        let moved = sub.join("a.txt");
        rename(&f, &moved).unwrap();
        assert!(moved.exists() && !f.exists());
        assert_eq!(
            rename(&sub, &sub.join("inner")).unwrap_err().kind(),
            ErrorKind::InvalidInput
        );
        delete(&sub, false).unwrap();
        assert!(!sub.exists());
    }

    #[test]
    fn rename_refuses_to_clobber() {
        let d = tempfile::tempdir().unwrap();
        fs::write(d.path().join("a"), "a").unwrap();
        fs::write(d.path().join("b"), "b").unwrap();
        let err = rename(&d.path().join("a"), &d.path().join("b")).unwrap_err();
        assert_eq!(err.kind(), ErrorKind::AlreadyExists);
        assert_eq!(fs::read_to_string(d.path().join("b")).unwrap(), "b");
    }

    #[test]
    fn rejects_bad_names() {
        let d = tempfile::tempdir().unwrap();
        for bad in ["a:b", "con.txt", "trail.", "  ", "q?"] {
            assert_eq!(
                create_file(&d.path().join(bad)).unwrap_err().kind(),
                ErrorKind::InvalidPath,
                "{bad}"
            );
        }
    }
}
