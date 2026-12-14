use serde::Serialize;
use std::fs::File;
use std::io::Read;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};
use ts_rs::TS;

/// One checkpoint is kept for every `STRIDE` lines.
pub const STRIDE: u64 = 1024;
const CHUNK: usize = 1 << 20;

#[derive(Debug, Default)]
pub(crate) struct IndexState {
    /// `checkpoints[k]` is the byte offset where line `k * STRIDE` starts.
    pub checkpoints: Vec<u64>,
    /// Newlines seen so far.
    pub newlines: u64,
    pub scanned: u64,
    pub done: bool,
    pub error: Option<String>,
}

impl IndexState {
    /// Lines whose start offset is known: every line up to the last newline,
    /// plus the final line once the scan has finished.
    pub fn known_lines(&self) -> u64 {
        if self.done {
            self.newlines + 1
        } else {
            self.newlines
        }
    }
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct IndexProgress {
    #[ts(type = "number")]
    pub scanned: u64,
    #[ts(type = "number")]
    pub total: u64,
    /// Lines known so far (all lines once `done`).
    #[ts(type = "number")]
    pub lines: u64,
    pub done: bool,
    pub error: Option<String>,
}

pub(crate) type SharedIndex = Arc<RwLock<IndexState>>;

/// Start indexing `path` from `start` (after any BOM) on a new thread.
pub(crate) fn spawn_indexer(
    path: PathBuf,
    start: u64,
    total: u64,
    index: SharedIndex,
    cancel: Arc<AtomicBool>,
    mut progress: impl FnMut(IndexProgress) + Send + 'static,
) {
    let _ = std::thread::Builder::new()
        .name("large-file-index".into())
        .spawn(move || {
            let report = |idx: &IndexState| IndexProgress {
                scanned: idx.scanned,
                total,
                lines: idx.known_lines(),
                done: idx.done,
                error: idx.error.clone(),
            };
            let result = scan(&path, start, &index, &cancel, |idx| progress(report(idx)));
            if let Ok(mut idx) = index.write() {
                match result {
                    Ok(()) => idx.done = true,
                    Err(e) => idx.error = Some(e),
                }
                let p = report(&idx);
                drop(idx);
                progress(p);
            }
        });
}

fn scan(
    path: &PathBuf,
    start: u64,
    index: &SharedIndex,
    cancel: &AtomicBool,
    mut on_progress: impl FnMut(&IndexState),
) -> Result<(), String> {
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    if start > 0 {
        use std::io::{Seek, SeekFrom};
        file.seek(SeekFrom::Start(start))
            .map_err(|e| e.to_string())?;
    }
    // checkpoints[0] (= start) is set by the caller before the thread runs.
    let mut buf = vec![0u8; CHUNK];
    let mut pos = start;
    let mut last_report = Instant::now();
    // Collect locally and publish once per chunk to keep lock traffic low.
    let mut newlines = 0u64;
    let mut pending: Vec<u64> = Vec::new();
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err("cancelled".into());
        }
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        for i in memchr::memchr_iter(b'\n', &buf[..n]) {
            newlines += 1;
            // STRIDE is a power of two.
            if newlines & (STRIDE - 1) == 0 {
                pending.push(pos + i as u64 + 1);
            }
        }
        pos += n as u64;
        {
            let mut idx = index.write().map_err(|e| e.to_string())?;
            idx.checkpoints.append(&mut pending);
            idx.newlines = newlines;
            idx.scanned = pos;
        }
        if last_report.elapsed() >= Duration::from_millis(100) {
            last_report = Instant::now();
            if let Ok(idx) = index.read() {
                on_progress(&idx);
            }
        }
    }
    Ok(())
}
