//! The last session (folder, tabs, cursor positions) and hot exit: unsaved
//! changes kept in the local database so that quitting, or a crash, never
//! loses them.
//!
//! Everything lives in `state.db` (see `settings::home_dir`), through the
//! same `saras-persistence` store the Tauri app uses. Unsaved text is stored
//! there, unencrypted, like an editor's swap file; it never leaves the
//! machine.

use crate::document::FileFormat;
use saras_core::FileStamp;
use saras_persistence::{RecentKind, RecoveryEntry, Store};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Session {
    pub folder: Option<PathBuf>,
    /// Folders expanded in the explorer.
    pub expanded: Vec<PathBuf>,
    pub hide_explorer: bool,
    pub tabs: Vec<TabState>,
    pub active: Option<usize>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TabState {
    pub path: Option<PathBuf>,
    /// The number of an untitled tab ("Untitled-3").
    pub untitled: usize,
    /// The recovery entry holding this tab's unsaved text, if any.
    pub recovery: Option<String>,
    /// 0-based cursor line and column (in characters).
    pub line: u32,
    pub column: u32,
    pub pinned: bool,
}

/// What a recovery entry needs besides the text to save it correctly later.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryMeta {
    pub format: FileFormat,
    /// The file's stamp when it was last read or saved. A save after the
    /// restore checks against this, so changes made on disk in between are
    /// caught as a conflict.
    pub stamp: Option<FileStamp>,
    pub language: String,
}

pub struct Recovered {
    pub content: String,
    pub meta: RecoveryMeta,
}

/// The database, shared with background writers. `None` when it couldn't
/// be opened: the app still works, without session and hot exit.
const GIT_TRUST_SCOPE: &str = "native:git-trust";
const AI_CONSENT_SCOPE: &str = "native:ai-consent";

#[derive(Clone)]
pub struct StateStore {
    store: Option<Arc<Store>>,
    /// Recovery entries this process wrote or restored. Only these are ever
    /// deleted, so a second running copy of Saras can't lose the other's.
    owned: Arc<Mutex<HashSet<String>>>,
}

impl StateStore {
    pub fn open(path: &Path) -> (Self, Option<String>) {
        match Store::open(path) {
            Ok(store) => (
                Self {
                    store: Some(Arc::new(store)),
                    owned: Default::default(),
                },
                None,
            ),
            Err(e) => (
                Self::none(),
                Some(format!("Session and unsaved-change backups are off: {e}")),
            ),
        }
    }

    /// Git directories the user chose to trust despite risky local config.
    pub fn trusted_git_dirs(&self) -> Vec<String> {
        self.store
            .as_ref()
            .and_then(|s| s.settings(GIT_TRUST_SCOPE).ok().flatten())
            .and_then(|v| v.get("gitDirs").cloned())
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default()
    }

    pub fn trust_git_dir(&self, git_dir: &str) -> Result<(), String> {
        let store = self
            .store
            .as_ref()
            .ok_or("the state database is not open, so the choice cannot be kept")?;
        let mut dirs = self.trusted_git_dirs();
        if !dirs.iter().any(|d| d == git_dir) {
            dirs.push(git_dir.to_string());
        }
        store
            .put_settings(GIT_TRUST_SCOPE, &serde_json::json!({ "gitDirs": dirs }))
            .map_err(|e| e.to_string())
    }

    /// The origin the user agreed to send AI requests to, per provider id.
    pub fn ai_consent(&self, provider: &str) -> Option<String> {
        self.store
            .as_ref()
            .and_then(|s| s.settings(AI_CONSENT_SCOPE).ok().flatten())
            .and_then(|v| v.get(provider).and_then(|o| o.as_str()).map(str::to_string))
    }

    /// Keep the user's consent to send `provider`'s requests to `origin`.
    /// Without a database the consent lasts until Saras quits (the caller
    /// keeps it in memory too).
    pub fn set_ai_consent(&self, provider: &str, origin: &str) -> Result<(), String> {
        let Some(store) = &self.store else {
            return Ok(());
        };
        let mut map = store
            .settings(AI_CONSENT_SCOPE)
            .ok()
            .flatten()
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();
        map.insert(provider.to_string(), serde_json::Value::from(origin));
        store
            .put_settings(AI_CONSENT_SCOPE, &serde_json::Value::Object(map))
            .map_err(|e| e.to_string())
    }

    pub fn none() -> Self {
        Self {
            store: None,
            owned: Default::default(),
        }
    }

    pub fn session(&self) -> Option<Session> {
        let value = self.store.as_ref()?.session().ok()??;
        serde_json::from_value(value).ok()
    }

    pub fn save_session(&self, session: &Session) -> Result<(), String> {
        let Some(store) = &self.store else {
            return Ok(());
        };
        let value = serde_json::to_value(session).map_err(|e| e.to_string())?;
        store.save_session(&value).map_err(|e| e.to_string())
    }

    /// Recovery entries by id, for the ids a restored session refers to.
    /// Each one returned becomes owned by this process.
    pub fn take_recovery(&self, ids: &HashSet<&str>) -> Vec<(String, Recovered)> {
        let Some(store) = &self.store else {
            return Vec::new();
        };
        let Ok(entries) = store.recovery() else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for e in entries {
            if !ids.contains(e.doc_id.as_str()) {
                continue;
            }
            let Ok(meta) = serde_json::from_value::<RecoveryMeta>(e.meta.clone()) else {
                continue;
            };
            self.owned.lock().unwrap().insert(e.doc_id.clone());
            out.push((
                e.doc_id,
                Recovered {
                    content: e.content,
                    meta,
                },
            ));
        }
        out
    }

    pub fn put_recovery(
        &self,
        id: &str,
        path: Option<&Path>,
        content: String,
        meta: &RecoveryMeta,
    ) -> Result<(), String> {
        let Some(store) = &self.store else {
            return Ok(());
        };
        let meta = serde_json::to_value(meta).map_err(|e| e.to_string())?;
        store
            .put_recovery(&RecoveryEntry {
                doc_id: id.to_string(),
                path: path.map(|p| p.display().to_string()),
                content,
                meta,
                updated_at: 0,
            })
            .map_err(|e| e.to_string())?;
        self.owned.lock().unwrap().insert(id.to_string());
        Ok(())
    }

    /// Delete a recovery entry this process owns.
    pub fn delete_recovery(&self, id: &str) {
        let Some(store) = &self.store else { return };
        if self.owned.lock().unwrap().remove(id) {
            let _ = store.delete_recovery(id);
        }
    }

    pub fn touch_recent(&self, path: &Path, kind: RecentKind) {
        if let Some(store) = &self.store {
            let _ = store.touch_recent(&path.display().to_string(), kind);
        }
    }

    /// Recently opened paths, newest first.
    pub fn recent(&self, kind: RecentKind, limit: usize) -> Vec<PathBuf> {
        let Some(store) = &self.store else {
            return Vec::new();
        };
        store
            .recent(kind, limit)
            .map(|v| v.into_iter().map(|r| PathBuf::from(r.path)).collect())
            .unwrap_or_default()
    }
}

/// A new id for a recovery entry.
pub fn new_recovery_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    format!(
        "native-{nanos:x}-{}-{}",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::Relaxed)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meta() -> RecoveryMeta {
        RecoveryMeta {
            format: FileFormat::default(),
            stamp: None,
            language: "text".into(),
        }
    }

    #[test]
    fn session_round_trip() {
        let d = tempfile::tempdir().unwrap();
        let (s, err) = StateStore::open(&d.path().join("state.db"));
        assert!(err.is_none());
        assert_eq!(s.session(), None);
        let session = Session {
            folder: Some(d.path().to_path_buf()),
            tabs: vec![TabState {
                path: Some(d.path().join("a.txt")),
                line: 3,
                column: 2,
                ..Default::default()
            }],
            active: Some(0),
            ..Default::default()
        };
        s.save_session(&session).unwrap();
        assert_eq!(s.session(), Some(session));
    }

    #[test]
    fn only_owned_recovery_is_deleted() {
        let d = tempfile::tempdir().unwrap();
        let db = d.path().join("state.db");
        let (a, _) = StateStore::open(&db);
        let (b, _) = StateStore::open(&db);
        a.put_recovery("from-a", None, "text a".into(), &meta())
            .unwrap();
        // Another process can't delete what it doesn't own.
        b.delete_recovery("from-a");
        let ids: HashSet<&str> = ["from-a"].into_iter().collect();
        let (c, _) = StateStore::open(&db);
        let got = c.take_recovery(&ids);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].1.content, "text a");
        // Once restored it's owned, and can be deleted.
        c.delete_recovery("from-a");
        assert!(c.take_recovery(&ids).is_empty());
    }

    #[test]
    fn ids_are_unique() {
        assert_ne!(new_recovery_id(), new_recovery_id());
    }
}
