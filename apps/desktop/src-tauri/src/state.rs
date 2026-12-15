use crate::commands::large::LargeSession;
use saras_core::{CoreError, CoreResult, ErrorKind};
use saras_file_service::AccessRegistry;
use saras_persistence::{RecentKind, Store};
use saras_terminal::TerminalManager;
use saras_workspace::WorkspaceWatcher;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

/// A file or folder dropped on the window, already granted.
#[derive(Debug, Clone, serde::Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DroppedPath {
    pub path: String,
    pub is_directory: bool,
}

pub struct AppState {
    pub access: AccessRegistry,
    pub store: Arc<Store>,
    watchers: Mutex<HashMap<PathBuf, WorkspaceWatcher>>,
    /// The running workspace search: its id and cancel flag.
    search: Mutex<Option<(u32, Arc<AtomicBool>)>>,
    pub terminals: TerminalManager,
    large: Mutex<(u32, HashMap<u32, Arc<LargeSession>>)>,
    pub git: crate::commands::git::SharedGit,
    pub lsp: saras_lsp::LspManager,
    /// Cancel flags of running utility operations (file hashing).
    ops: Mutex<HashMap<u32, Arc<AtomicBool>>>,
    /// AI provider keys (OS credential store or this session only).
    pub secrets: saras_secrets::Secrets,
    /// Running AI requests.
    pub ai: crate::commands::ai::AiRequests,
    /// Paths from the command line, handed to the front-end once.
    startup: Mutex<Option<crate::startup::StartupPaths>>,
}

impl AppState {
    pub fn open(db_path: &Path) -> CoreResult<Self> {
        Ok(Self::with_store(Store::open(db_path)?))
    }

    pub fn with_store(store: Store) -> Self {
        Self {
            access: AccessRegistry::new(),
            store: Arc::new(store),
            watchers: Mutex::new(HashMap::new()),
            search: Mutex::new(None),
            terminals: TerminalManager::new(),
            large: Mutex::new((0, HashMap::new())),
            git: Default::default(),
            lsp: saras_lsp::LspManager::new(),
            ops: Mutex::new(HashMap::new()),
            secrets: saras_secrets::Secrets::new(),
            ai: Default::default(),
            startup: Mutex::new(None),
        }
    }

    /// Resolve a path from the front-end. A path that is not granted in this
    /// run is accepted if the user opened it (or a folder containing it) in
    /// an earlier run: the recent list is written only by native code, so
    /// this restores grants without trusting the session JSON.
    pub fn resolve(&self, raw: &str) -> CoreResult<PathBuf> {
        match self.access.resolve(raw) {
            Err(e) if e.kind() == ErrorKind::AccessNotGranted => {
                self.regrant_from_recents(raw)?;
                self.access.resolve(raw)
            }
            other => other,
        }
    }

    pub fn resolve_inside_root(&self, raw: &str) -> CoreResult<PathBuf> {
        self.access.resolve_inside_root(raw)
    }

    fn regrant_from_recents(&self, raw: &str) -> CoreResult<()> {
        let target = saras_file_service::access::canonicalize_lenient(Path::new(raw))?;
        let files = self.store.recent(RecentKind::File, usize::MAX)?;
        if files.iter().any(|r| Path::new(&r.path) == target) {
            self.access.grant_file(&target)?;
            return Ok(());
        }
        let folders = self.store.recent(RecentKind::Folder, usize::MAX)?;
        if let Some(root) = folders.iter().find(|r| target.starts_with(&r.path)) {
            self.access.grant_root(Path::new(&root.path))?;
            return Ok(());
        }
        Err(CoreError::AccessNotGranted(target))
    }

    /// Grant a user-chosen file and remember it.
    pub fn grant_file(&self, path: &Path) -> CoreResult<PathBuf> {
        let canonical = self.access.grant_file(path)?;
        self.store
            .touch_recent(&canonical.to_string_lossy(), RecentKind::File)?;
        Ok(canonical)
    }

    /// Grant a user-chosen folder and remember it.
    pub fn grant_folder(&self, path: &Path) -> CoreResult<PathBuf> {
        let canonical = self.access.grant_root(path)?;
        self.store
            .touch_recent(&canonical.to_string_lossy(), RecentKind::Folder)?;
        Ok(canonical)
    }

    pub fn grant_dropped(&self, paths: &[PathBuf]) -> Vec<DroppedPath> {
        paths
            .iter()
            .filter_map(|p| {
                let is_directory = p.is_dir();
                let granted = if is_directory {
                    self.grant_folder(p)
                } else {
                    self.grant_file(p)
                };
                granted
                    .map_err(|e| tracing::warn!(path = %p.display(), error = %e, "drop refused"))
                    .ok()
                    .map(|path| DroppedPath {
                        path: path.to_string_lossy().into_owned(),
                        is_directory,
                    })
            })
            .collect()
    }

    pub fn set_startup(&self, paths: crate::startup::StartupPaths) {
        *self.startup.lock().unwrap_or_else(|e| e.into_inner()) = Some(paths);
    }

    /// The command-line paths, the first time only (a reloaded page must
    /// not reopen them).
    pub fn take_startup(&self) -> crate::startup::StartupPaths {
        self.startup
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
            .unwrap_or_default()
    }

    pub fn set_watcher(&self, root: PathBuf, watcher: WorkspaceWatcher) {
        if let Ok(mut w) = self.watchers.lock() {
            w.insert(root, watcher);
        }
    }

    pub fn stop_watcher(&self, root: &Path) {
        if let Ok(mut w) = self.watchers.lock() {
            w.remove(root);
        }
    }

    /// Register a cancellable operation.
    pub fn begin_op(&self, id: u32) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        let mut ops = self.ops.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(previous) = ops.insert(id, flag.clone()) {
            previous.store(true, Ordering::Relaxed);
        }
        flag
    }

    pub fn cancel_op(&self, id: u32) {
        if let Some(flag) = self.ops.lock().unwrap_or_else(|e| e.into_inner()).get(&id) {
            flag.store(true, Ordering::Relaxed);
        }
    }

    pub fn end_op(&self, id: u32) {
        self.ops
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id);
    }

    /// Register a new search, cancelling the one before it.
    pub fn begin_search(&self, id: u32) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut current) = self.search.lock() {
            if let Some((_, previous)) = current.replace((id, flag.clone())) {
                previous.store(true, Ordering::Relaxed);
            }
        }
        flag
    }

    pub fn cancel_search(&self, id: u32) {
        if let Ok(current) = self.search.lock() {
            if let Some((running, flag)) = current.as_ref() {
                if *running == id {
                    flag.store(true, Ordering::Relaxed);
                }
            }
        }
    }

    pub fn add_large_session(&self, session: Arc<LargeSession>) -> u32 {
        let mut guard = self.large.lock().unwrap_or_else(|e| e.into_inner());
        guard.0 += 1;
        let id = guard.0;
        guard.1.insert(id, session);
        id
    }

    pub fn large_session(&self, id: u32) -> Option<Arc<LargeSession>> {
        self.large.lock().ok()?.1.get(&id).cloned()
    }

    pub fn remove_large_session(&self, id: u32) -> Option<Arc<LargeSession>> {
        self.large.lock().ok()?.1.remove(&id)
    }

    pub fn is_watching(&self, root: &Path) -> bool {
        self.watchers
            .lock()
            .map(|w| w.contains_key(root))
            .unwrap_or(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recents_restore_grants_but_unknown_paths_stay_refused() {
        let d = tempfile::tempdir().unwrap();
        let ws = d.path().join("ws");
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::write(ws.join("a.txt"), "a").unwrap();
        std::fs::write(d.path().join("lone.txt"), "l").unwrap();
        std::fs::write(d.path().join("other.txt"), "o").unwrap();

        let store = Store::open_in_memory().unwrap();
        {
            let first_run = AppState::with_store(Store::open_in_memory().unwrap());
            assert!(first_run
                .resolve(ws.join("a.txt").to_str().unwrap())
                .is_err());
        }
        let canonical_ws = dunce::canonicalize(&ws).unwrap();
        let canonical_lone = dunce::canonicalize(d.path().join("lone.txt")).unwrap();
        store
            .touch_recent(&canonical_ws.to_string_lossy(), RecentKind::Folder)
            .unwrap();
        store
            .touch_recent(&canonical_lone.to_string_lossy(), RecentKind::File)
            .unwrap();

        let state = AppState::with_store(store);
        assert!(state.resolve(ws.join("a.txt").to_str().unwrap()).is_ok());
        assert!(state
            .resolve(d.path().join("lone.txt").to_str().unwrap())
            .is_ok());
        let other = d.path().join("other.txt");
        assert_eq!(
            state.resolve(other.to_str().unwrap()).unwrap_err().kind(),
            ErrorKind::AccessNotGranted
        );
    }
}
