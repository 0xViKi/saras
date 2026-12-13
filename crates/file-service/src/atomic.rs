//! Crash-safe file replacement.
//!
//! Data is written to a temporary file in the destination's directory,
//! flushed to stable storage, then renamed over the destination. A crash at
//! any point leaves either the old or the new content, never a truncated mix.
//!
//! * Symlinks are followed: the link's target is replaced, not the link.
//! * Unix permission bits and the Windows read-only flag are carried over.
//! * If the directory is not writable but the file is (common for system
//!   config files edited with elevated file ACLs), the write falls back to
//!   rewriting the file in place, which is not atomic. This is logged.

use saras_core::{CoreError, CoreResult, FileStamp};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;

pub fn write_atomic(path: &Path, bytes: &[u8]) -> CoreResult<FileStamp> {
    let target = match fs::canonicalize(path) {
        Ok(real) => dunce::simplified(&real).to_path_buf(),
        Err(_) => path.to_path_buf(),
    };
    let dir = target
        .parent()
        .ok_or_else(|| CoreError::InvalidPath(format!("{} has no parent", target.display())))?;
    let existing = fs::metadata(&target).ok();
    if let Some(meta) = &existing {
        if meta.is_dir() {
            return Err(CoreError::InvalidPath(format!(
                "{} is a directory",
                target.display()
            )));
        }
        if meta.permissions().readonly() {
            return Err(CoreError::PermissionDenied(target));
        }
    }

    let mut tmp = match tempfile::Builder::new()
        .prefix(".saras-")
        .suffix(".tmp")
        .tempfile_in(dir)
    {
        Ok(tmp) => tmp,
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied && existing.is_some() => {
            tracing::warn!(path = %target.display(), "directory not writable; rewriting in place");
            return write_in_place(&target, bytes);
        }
        Err(e) => return Err(CoreError::io(dir, e)),
    };
    let tmp_path = tmp.path().to_path_buf();
    tmp.write_all(bytes)
        .map_err(|e| CoreError::io(&tmp_path, e))?;
    tmp.as_file()
        .sync_all()
        .map_err(|e| CoreError::io(&tmp_path, e))?;
    if let Some(meta) = &existing {
        fs::set_permissions(&tmp_path, meta.permissions())
            .map_err(|e| CoreError::io(&tmp_path, e))?;
    }
    tmp.persist(&target)
        .map_err(|e| CoreError::io(&target, e.error))?;
    sync_dir(dir);
    crate::stamp(&target)
}

fn write_in_place(path: &Path, bytes: &[u8]) -> CoreResult<FileStamp> {
    let mut file = OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(path)
        .map_err(|e| CoreError::io(path, e))?;
    file.write_all(bytes).map_err(|e| CoreError::io(path, e))?;
    file.sync_all().map_err(|e| CoreError::io(path, e))?;
    crate::stamp(path)
}

/// Persist the rename itself. Only meaningful (and possible) on Unix.
fn sync_dir(dir: &Path) {
    #[cfg(unix)]
    if let Ok(d) = fs::File::open(dir) {
        let _ = d.sync_all();
    }
    #[cfg(not(unix))]
    let _ = dir;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_and_replaces() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("f.txt");
        write_atomic(&p, b"one").unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"one");
        let stamp = write_atomic(&p, b"two!").unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"two!");
        assert_eq!(stamp.size, 4);
        let leftovers: Vec<_> = fs::read_dir(d.path())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().starts_with(".saras-"))
            .collect();
        assert!(leftovers.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn preserves_mode_and_follows_symlinks() {
        use std::os::unix::fs::PermissionsExt;
        let d = tempfile::tempdir().unwrap();
        let real = d.path().join("real.sh");
        fs::write(&real, "old").unwrap();
        fs::set_permissions(&real, fs::Permissions::from_mode(0o750)).unwrap();
        let link = d.path().join("link.sh");
        std::os::unix::fs::symlink(&real, &link).unwrap();

        write_atomic(&link, b"new").unwrap();
        assert!(fs::symlink_metadata(&link)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(fs::read(&real).unwrap(), b"new");
        assert_eq!(
            fs::metadata(&real).unwrap().permissions().mode() & 0o777,
            0o750
        );
    }

    #[test]
    fn refuses_readonly_and_directories() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("ro.txt");
        fs::write(&p, "x").unwrap();
        let mut perms = fs::metadata(&p).unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&p, perms).unwrap();
        assert!(matches!(
            write_atomic(&p, b"y"),
            Err(CoreError::PermissionDenied(_))
        ));
        assert!(write_atomic(d.path(), b"y").is_err());
    }
}
