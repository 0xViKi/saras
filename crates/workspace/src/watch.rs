use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use saras_core::{CoreError, CoreResult};
use serde::Serialize;
use std::collections::BTreeSet;
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc;
use std::time::{Duration, Instant};
use ts_rs::TS;

/// Events are coalesced over this window before being delivered.
pub const DEBOUNCE: Duration = Duration::from_millis(150);

/// A set of paths under `root` that changed in some way (created, modified,
/// removed or renamed). Consumers re-read what they care about; the kind of
/// change is not reported because platforms disagree on it.
#[derive(Debug, Clone, Serialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ChangeBatch {
    pub root: String,
    pub paths: Vec<String>,
    /// The platform reported lost events; consumers should refresh fully.
    pub rescan: bool,
}

/// Watches a folder recursively until dropped.
pub struct WorkspaceWatcher {
    _watcher: RecommendedWatcher,
    root: PathBuf,
}

impl WorkspaceWatcher {
    pub fn start<F>(root: &Path, on_change: F) -> CoreResult<Self>
    where
        F: Fn(ChangeBatch) + Send + 'static,
    {
        let (tx, rx) = mpsc::channel::<notify::Result<notify::Event>>();
        let mut watcher = notify::recommended_watcher(move |res| {
            let _ = tx.send(res);
        })
        .map_err(|e| CoreError::Internal(format!("cannot create watcher: {e}")))?;
        watcher
            .watch(root, RecursiveMode::Recursive)
            .map_err(|e| CoreError::Internal(format!("cannot watch {}: {e}", root.display())))?;

        let root_str = root.to_string_lossy().into_owned();
        std::thread::Builder::new()
            .name("saras-watch".into())
            .spawn(move || debounce_loop(&rx, &root_str, &on_change))
            .map_err(|e| CoreError::Internal(e.to_string()))?;
        Ok(Self {
            _watcher: watcher,
            root: root.to_path_buf(),
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }
}

/// Runs until the watcher (and so the channel sender) is dropped.
fn debounce_loop(
    rx: &mpsc::Receiver<notify::Result<notify::Event>>,
    root: &str,
    on_change: &dyn Fn(ChangeBatch),
) {
    let mut pending = BTreeSet::new();
    let mut rescan = false;
    let mut deadline: Option<Instant> = None;
    loop {
        let msg = match deadline {
            Some(d) => rx.recv_timeout(d.saturating_duration_since(Instant::now())),
            None => rx.recv().map_err(|_| mpsc::RecvTimeoutError::Disconnected),
        };
        match msg {
            Ok(Ok(event)) => {
                rescan |= event.need_rescan();
                pending.extend(event.paths.into_iter().filter(|p| !is_noise(p)));
                if (!pending.is_empty() || rescan) && deadline.is_none() {
                    deadline = Some(Instant::now() + DEBOUNCE);
                }
            }
            Ok(Err(e)) => tracing::warn!(error = %e, "watch error"),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                let paths = std::mem::take(&mut pending)
                    .into_iter()
                    .map(|p: PathBuf| p.to_string_lossy().into_owned())
                    .collect();
                on_change(ChangeBatch {
                    root: root.to_string(),
                    paths,
                    rescan,
                });
                rescan = false;
                deadline = None;
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
        }
    }
}

/// Changes nobody looks at: Git's object store and Saras's own temp files
/// from atomic saves.
fn is_noise(path: &Path) -> bool {
    let in_git_internals = path.components().collect::<Vec<_>>().windows(2).any(|w| {
        matches!(w, [Component::Normal(a), Component::Normal(b)]
            if *a == ".git" && (*b == "objects" || *b == "logs"))
    });
    let our_temp = path
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.starts_with(".saras-") && n.ends_with(".tmp"));
    in_git_internals || our_temp
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[test]
    fn filters_noise() {
        assert!(is_noise(Path::new("/w/.git/objects/ab/cd")));
        assert!(is_noise(Path::new("/w/src/.saras-x1.tmp")));
        assert!(!is_noise(Path::new("/w/.git/HEAD")));
        assert!(!is_noise(Path::new("/w/src/main.rs")));
    }

    #[test]
    fn reports_created_files() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path().canonicalize().unwrap();
        let seen = Arc::new(Mutex::new(Vec::<ChangeBatch>::new()));
        let sink = seen.clone();
        let _w = WorkspaceWatcher::start(&root, move |b| sink.lock().unwrap().push(b)).unwrap();
        std::thread::sleep(Duration::from_millis(100));
        std::fs::write(root.join("new.txt"), "x").unwrap();

        let deadline = Instant::now() + Duration::from_secs(5);
        let target = root.join("new.txt").to_string_lossy().into_owned();
        while Instant::now() < deadline {
            if seen
                .lock()
                .unwrap()
                .iter()
                .any(|b| b.paths.contains(&target))
            {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        panic!("no change reported: {:?}", seen.lock().unwrap());
    }
}
