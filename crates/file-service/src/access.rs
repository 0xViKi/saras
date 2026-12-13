//! Path access policy.
//!
//! The front-end runs in a webview and is treated as less trusted than the
//! native side. It never gets blanket filesystem access: a path is usable
//! only if it lies inside a granted root folder or is an individually granted
//! file. Grants are added only by native code, in response to user actions.
//!
//! Paths are canonicalised before the check, so `..` segments and symlinks
//! cannot escape a root. A consequence is that a symlink inside a workspace
//! pointing outside it is refused unless its target is granted too.

use saras_core::{CoreError, CoreResult};
use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::sync::RwLock;

#[derive(Debug, Default)]
pub struct AccessRegistry {
    roots: RwLock<Vec<PathBuf>>,
    files: RwLock<HashSet<PathBuf>>,
}

impl AccessRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Grant access to a directory tree. Returns the canonical path.
    pub fn grant_root(&self, path: &Path) -> CoreResult<PathBuf> {
        let canonical = canonicalize_existing(path)?;
        if !canonical.is_dir() {
            return Err(CoreError::InvalidPath(format!(
                "{} is not a directory",
                path.display()
            )));
        }
        let mut roots = self.roots.write().map_err(poisoned)?;
        if !roots.contains(&canonical) {
            roots.push(canonical.clone());
        }
        Ok(canonical)
    }

    pub fn revoke_root(&self, path: &Path) -> CoreResult<()> {
        let canonical = canonicalize_lenient(path)?;
        self.roots
            .write()
            .map_err(poisoned)?
            .retain(|r| r != &canonical);
        Ok(())
    }

    /// Grant access to one file, which need not exist yet (Save As).
    pub fn grant_file(&self, path: &Path) -> CoreResult<PathBuf> {
        let canonical = canonicalize_lenient(path)?;
        self.files
            .write()
            .map_err(poisoned)?
            .insert(canonical.clone());
        Ok(canonical)
    }

    pub fn roots(&self) -> Vec<PathBuf> {
        self.roots.read().map(|r| r.clone()).unwrap_or_default()
    }

    /// Resolve a path supplied by the front-end, refusing it unless granted.
    pub fn resolve(&self, raw: &str) -> CoreResult<PathBuf> {
        let path = canonicalize_lenient(&validate_raw(raw)?)?;
        if self.is_granted(&path)? {
            Ok(path)
        } else {
            Err(CoreError::AccessNotGranted(path))
        }
    }

    /// Like [`resolve`](Self::resolve), but the path must be strictly inside a
    /// granted root. Used for create, rename and delete so that a root
    /// folder itself cannot be removed and a lone file grant cannot be used
    /// to create siblings.
    pub fn resolve_inside_root(&self, raw: &str) -> CoreResult<PathBuf> {
        let path = canonicalize_lenient(&validate_raw(raw)?)?;
        let roots = self.roots.read().map_err(poisoned)?;
        if roots.iter().any(|r| path != *r && path.starts_with(r)) {
            Ok(path)
        } else {
            Err(CoreError::AccessNotGranted(path))
        }
    }

    fn is_granted(&self, path: &Path) -> CoreResult<bool> {
        if self.files.read().map_err(poisoned)?.contains(path) {
            return Ok(true);
        }
        Ok(self
            .roots
            .read()
            .map_err(poisoned)?
            .iter()
            .any(|r| path.starts_with(r)))
    }
}

fn poisoned<T>(_: std::sync::PoisonError<T>) -> CoreError {
    CoreError::Internal("access registry lock poisoned".into())
}

fn validate_raw(raw: &str) -> CoreResult<PathBuf> {
    if raw.is_empty() {
        return Err(CoreError::InvalidPath("empty path".into()));
    }
    if raw.contains('\0') {
        return Err(CoreError::InvalidPath("path contains a NUL byte".into()));
    }
    let path = PathBuf::from(raw);
    if !path.is_absolute() {
        return Err(CoreError::InvalidPath(format!(
            "{raw} is not an absolute path"
        )));
    }
    Ok(path)
}

fn canonicalize_existing(path: &Path) -> CoreResult<PathBuf> {
    dunce::canonicalize(path).map_err(|e| CoreError::io(path, e))
}

/// Canonicalise a path whose final component may not exist yet. The parent
/// must exist, and the final component must be a plain name.
pub fn canonicalize_lenient(path: &Path) -> CoreResult<PathBuf> {
    if let Ok(c) = dunce::canonicalize(path) {
        return Ok(c);
    }
    let name = match path.components().next_back() {
        Some(Component::Normal(name)) => name.to_owned(),
        _ => {
            return Err(CoreError::InvalidPath(format!(
                "{} has no file name",
                path.display()
            )))
        }
    };
    let parent = path
        .parent()
        .ok_or_else(|| CoreError::InvalidPath(format!("{} has no parent", path.display())))?;
    Ok(canonicalize_existing(parent)?.join(name))
}

#[cfg(test)]
mod tests {
    use super::*;
    use saras_core::ErrorKind;

    fn setup() -> (tempfile::TempDir, AccessRegistry, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("ws");
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::write(root.join("sub/a.txt"), "a").unwrap();
        std::fs::write(dir.path().join("secret.txt"), "s").unwrap();
        let reg = AccessRegistry::new();
        reg.grant_root(&root).unwrap();
        (dir, reg, root)
    }

    #[test]
    fn allows_paths_inside_root() {
        let (_d, reg, root) = setup();
        assert!(reg
            .resolve(root.join("sub/a.txt").to_str().unwrap())
            .is_ok());
        assert!(reg
            .resolve(root.join("sub/new.txt").to_str().unwrap())
            .is_ok());
    }

    #[test]
    fn refuses_traversal_out_of_root() {
        let (_d, reg, root) = setup();
        let sneaky = format!("{}/sub/../../secret.txt", root.display());
        assert_eq!(
            reg.resolve(&sneaky).unwrap_err().kind(),
            ErrorKind::AccessNotGranted
        );
    }

    #[test]
    fn refuses_relative_and_nul_paths() {
        let (_d, reg, _root) = setup();
        assert_eq!(
            reg.resolve("sub/a.txt").unwrap_err().kind(),
            ErrorKind::InvalidPath
        );
        assert_eq!(
            reg.resolve("/tmp/a\0b").unwrap_err().kind(),
            ErrorKind::InvalidPath
        );
        assert_eq!(reg.resolve("").unwrap_err().kind(), ErrorKind::InvalidPath);
    }

    #[test]
    fn file_grant_covers_only_that_file() {
        let (d, reg, _root) = setup();
        let secret = d.path().join("secret.txt");
        reg.grant_file(&secret).unwrap();
        assert!(reg.resolve(secret.to_str().unwrap()).is_ok());
        let sibling = d.path().join("other.txt");
        assert!(reg.resolve(sibling.to_str().unwrap()).is_err());
        assert!(reg.resolve_inside_root(secret.to_str().unwrap()).is_err());
    }

    #[test]
    fn root_itself_cannot_be_mutated() {
        let (_d, reg, root) = setup();
        assert!(reg.resolve_inside_root(root.to_str().unwrap()).is_err());
        assert!(reg
            .resolve_inside_root(root.join("sub").to_str().unwrap())
            .is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn symlink_escaping_root_is_refused() {
        let (d, reg, root) = setup();
        std::os::unix::fs::symlink(d.path().join("secret.txt"), root.join("link")).unwrap();
        assert!(reg.resolve(root.join("link").to_str().unwrap()).is_err());
    }

    #[test]
    fn revoke_removes_root() {
        let (_d, reg, root) = setup();
        reg.revoke_root(&root).unwrap();
        assert!(reg
            .resolve(root.join("sub/a.txt").to_str().unwrap())
            .is_err());
    }
}
