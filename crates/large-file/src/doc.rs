use crate::index::{spawn_indexer, IndexProgress, IndexState, SharedIndex, STRIDE};
use saras_core::{CoreError, CoreResult, FileStamp, LineEnding, TextEncoding};
use saras_file_service::detect;
use serde::Serialize;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use ts_rs::TS;

/// Longest part of a line returned for display. The rest is counted, not
/// sent; such lines cannot be edited in large-file mode.
pub const MAX_LINE_BYTES: usize = 64 * 1024;
/// Most lines one edit may remove (their text is returned for undo).
const MAX_REPLACE_LINES: u64 = 10_000;
/// Most lines one read may return.
const MAX_READ_LINES: u64 = 2_000;
const SAMPLE: usize = 64 * 1024;

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LargeFileInfo {
    pub path: String,
    #[ts(type = "number")]
    pub size: u64,
    pub encoding: TextEncoding,
    pub has_bom: bool,
    pub line_ending: LineEnding,
    pub stamp: FileStamp,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LargeLine {
    pub text: String,
    /// Bytes of this line not included in `text` (0 if complete).
    #[ts(type = "number")]
    pub truncated: u64,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LinesChunk {
    #[ts(type = "number")]
    pub start: u64,
    pub lines: Vec<LargeLine>,
    /// Lines in the document so far (final once indexing is done).
    #[ts(type = "number")]
    pub total_lines: u64,
    pub indexing: bool,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LineEditOutcome {
    /// The lines that were replaced, for undo.
    pub removed: Vec<String>,
    #[ts(type = "number")]
    pub total_lines: u64,
}

/// A run of lines: either lines `start..start+count` of the file on disk,
/// or lines held in memory.
#[derive(Debug, Clone)]
pub(crate) enum Piece {
    Original { start: u64, count: u64 },
    Added(Vec<String>),
}

impl Piece {
    fn len(&self) -> u64 {
        match self {
            Piece::Original { count, .. } => *count,
            Piece::Added(lines) => lines.len() as u64,
        }
    }
}

/// An open large file: its index, its edits, and how to read it.
pub struct LargeFile {
    pub info: LargeFileInfo,
    path: PathBuf,
    bom_len: u64,
    pub(crate) index: SharedIndex,
    index_cancel: Arc<AtomicBool>,
    /// `None` until editing starts (needs the full index).
    pieces: Option<Vec<Piece>>,
}

impl Drop for LargeFile {
    fn drop(&mut self) {
        self.index_cancel.store(true, Ordering::Relaxed);
    }
}

fn io(path: &Path) -> impl Fn(std::io::Error) -> CoreError + '_ {
    move |e| CoreError::io(path, e)
}

/// Detect encoding and BOM from the start of a file. A UTF-8 sample that
/// is only invalid because it was cut mid-character still counts as UTF-8.
fn detect_sample(sample: &[u8]) -> detect::Detected {
    let d = detect::detect_encoding(sample);
    if d.encoding != TextEncoding::Utf8 && d.bom_len == 0 {
        if let Err(e) = std::str::from_utf8(sample) {
            if e.error_len().is_none() && e.valid_up_to() + 4 >= sample.len() {
                return detect::Detected {
                    encoding: TextEncoding::Utf8,
                    bom_len: 0,
                };
            }
        }
    }
    d
}

fn dominant_line_ending(sample: &[u8]) -> LineEnding {
    let lf = memchr::memchr_iter(b'\n', sample).count();
    let crlf = memchr::memmem::find_iter(sample, b"\r\n").count();
    if lf > 0 && crlf * 2 > lf {
        LineEnding::Crlf
    } else {
        LineEnding::Lf
    }
}

/// Strip the line terminator (`\n` and a preceding `\r`).
fn trim_eol(buf: &mut Vec<u8>) {
    if buf.last() == Some(&b'\n') {
        buf.pop();
        if buf.last() == Some(&b'\r') {
            buf.pop();
        }
    }
}

impl LargeFile {
    /// Open `path` and start indexing it in the background. `progress` is
    /// called from the indexing thread.
    pub fn open(
        path: &Path,
        progress: impl FnMut(IndexProgress) + Send + 'static,
    ) -> CoreResult<Self> {
        let mut file = File::open(path).map_err(io(path))?;
        let meta = file.metadata().map_err(io(path))?;
        if meta.is_dir() {
            return Err(CoreError::InvalidPath(format!(
                "{} is a directory",
                path.display()
            )));
        }
        let mut sample = vec![0u8; SAMPLE.min(meta.len() as usize)];
        file.read_exact(&mut sample).map_err(io(path))?;
        let detected = detect_sample(&sample);
        if matches!(
            detected.encoding,
            TextEncoding::Utf16le | TextEncoding::Utf16be
        ) {
            return Err(CoreError::InvalidInput(
                "large-file mode does not support UTF-16 files".into(),
            ));
        }
        if !sample.contains(&b'\n') && sample.contains(&b'\r') {
            return Err(CoreError::InvalidInput(
                "large-file mode does not support files with CR-only line endings".into(),
            ));
        }
        let info = LargeFileInfo {
            path: path.to_string_lossy().into_owned(),
            size: meta.len(),
            encoding: detected.encoding,
            has_bom: detected.bom_len > 0,
            line_ending: dominant_line_ending(&sample),
            stamp: saras_file_service::stamp(path)?,
        };
        let index: SharedIndex = Arc::new(RwLock::new(IndexState {
            checkpoints: vec![detected.bom_len as u64],
            scanned: detected.bom_len as u64,
            ..IndexState::default()
        }));
        let cancel = Arc::new(AtomicBool::new(false));
        spawn_indexer(
            path.to_path_buf(),
            detected.bom_len as u64,
            meta.len(),
            index.clone(),
            cancel.clone(),
            progress,
        );
        Ok(Self {
            info,
            path: path.to_path_buf(),
            bom_len: detected.bom_len as u64,
            index,
            index_cancel: cancel,
            pieces: None,
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn is_dirty(&self) -> bool {
        self.pieces
            .as_ref()
            .is_some_and(|p| !(p.len() == 1 && matches!(p[0], Piece::Original { start: 0, .. })))
    }

    fn index_done(&self) -> CoreResult<(bool, u64)> {
        let idx = self
            .index
            .read()
            .map_err(|e| CoreError::Internal(e.to_string()))?;
        if let Some(e) = &idx.error {
            return Err(CoreError::Internal(format!("indexing failed: {e}")));
        }
        Ok((idx.done, idx.known_lines()))
    }

    /// Lines in the document, and whether indexing is still running.
    pub fn total_lines(&self) -> CoreResult<(u64, bool)> {
        if let Some(p) = &self.pieces {
            return Ok((p.iter().map(Piece::len).sum(), false));
        }
        let (done, known) = self.index_done()?;
        Ok((known, !done))
    }

    /// Refuse to read a file that changed on disk since it was opened.
    fn check_unchanged(&self) -> CoreResult<()> {
        if saras_file_service::stamp(&self.path)? != self.info.stamp {
            return Err(CoreError::Conflict(self.path.clone()));
        }
        Ok(())
    }

    /// A consistent copy of the document for long reads (search), so the
    /// file stays readable while it runs.
    pub fn snapshot(&self) -> CoreResult<Snapshot> {
        let (total, _) = self.total_lines()?;
        Ok(Snapshot {
            path: self.path.clone(),
            encoding: self.info.encoding,
            size: self.info.size,
            index: self.index.clone(),
            pieces: self.pieces.clone().unwrap_or_else(|| {
                vec![Piece::Original {
                    start: 0,
                    count: total,
                }]
            }),
            total_original: self.index_done()?.1,
        })
    }

    pub fn read_lines(&self, start: u64, count: u64) -> CoreResult<LinesChunk> {
        self.check_unchanged()?;
        let (total, indexing) = self.total_lines()?;
        let mut snap = self.snapshot()?;
        let count = if indexing && self.pieces.is_none() {
            // Lines past the index can still be read sequentially from the
            // nearest checkpoint, so the first screen shows at once.
            snap.pieces = vec![Piece::Original {
                start: 0,
                count: u64::MAX / 2,
            }];
            count.min(MAX_READ_LINES)
        } else {
            count.min(MAX_READ_LINES).min(total.saturating_sub(start))
        };
        let mut lines = Vec::with_capacity(count as usize);
        let mut eof = false;
        let stop = (indexing && self.pieces.is_none()).then_some(&mut eof);
        snap.for_each_line_until_eof(start, count, MAX_LINE_BYTES, stop, |line| {
            lines.push(line);
            true
        })?;
        Ok(LinesChunk {
            start,
            total_lines: total.max(start + lines.len() as u64),
            lines,
            indexing,
        })
    }

    /// Replace `delete` lines at `start` with `insert`. Needs the full
    /// index. Lines in `insert` must not contain line breaks.
    pub fn replace_lines(
        &mut self,
        start: u64,
        delete: u64,
        insert: Vec<String>,
    ) -> CoreResult<LineEditOutcome> {
        let (done, known) = self.index_done()?;
        if !done {
            return Err(CoreError::InvalidInput(
                "the file is still being indexed; editing is available when it finishes".into(),
            ));
        }
        if delete > MAX_REPLACE_LINES {
            return Err(CoreError::InvalidInput(format!(
                "at most {MAX_REPLACE_LINES} lines can be replaced at once"
            )));
        }
        if insert.iter().any(|l| l.contains('\n') || l.contains('\r')) {
            return Err(CoreError::InvalidInput(
                "a line cannot contain a line break".into(),
            ));
        }
        if insert.iter().any(|l| l.len() > MAX_LINE_BYTES) {
            return Err(CoreError::InvalidInput(
                "the line is too long for large-file mode".into(),
            ));
        }
        for line in &insert {
            encode_line(line, self.info.encoding)?;
        }
        self.check_unchanged()?;
        let pieces = self.pieces.get_or_insert_with(|| {
            vec![Piece::Original {
                start: 0,
                count: known,
            }]
        });
        let total: u64 = pieces.iter().map(Piece::len).sum();
        if start > total || start + delete > total {
            return Err(CoreError::InvalidInput(format!(
                "lines {start}..{} are outside the document ({total} lines)",
                start + delete
            )));
        }
        // Read the lines being removed (for undo) before changing anything.
        let snap = Snapshot {
            path: self.path.clone(),
            encoding: self.info.encoding,
            size: self.info.size,
            index: self.index.clone(),
            pieces: pieces.clone(),
            total_original: known,
        };
        let mut removed = Vec::with_capacity(delete as usize);
        let mut truncated = false;
        snap.for_each_line(start, delete, MAX_LINE_BYTES, |l| {
            truncated |= l.truncated > 0;
            removed.push(l.text);
            true
        })?;
        if truncated {
            return Err(CoreError::InvalidInput(
                "the line is too long to edit".into(),
            ));
        }

        split_at(pieces, start);
        split_at(pieces, start + delete);
        let (first, after) = piece_range(pieces, start, start + delete);
        pieces.splice(first..after, std::iter::once(Piece::Added(insert)));
        pieces.retain(|p| p.len() > 0);
        merge_added(pieces);
        let total_lines = pieces.iter().map(Piece::len).sum();
        Ok(LineEditOutcome {
            removed,
            total_lines,
        })
    }

    /// Write the document to its file (or `target`, for Save As): streamed
    /// into a temporary file, then renamed over the destination. `progress(written, estimate)` is called as
    /// it goes. Afterwards the file is re-opened (and re-indexed).
    pub fn save(
        &mut self,
        target: Option<&Path>,
        cancel: &AtomicBool,
        progress: impl FnMut(u64, u64),
        reindex: impl FnMut(IndexProgress) + Send + 'static,
    ) -> CoreResult<FileStamp> {
        let (done, _) = self.index_done()?;
        if !done {
            return Err(CoreError::InvalidInput(
                "the file is still being indexed".into(),
            ));
        }
        self.check_unchanged()?;
        let snap = self.snapshot()?;
        let eol: &[u8] = match self.info.line_ending {
            LineEnding::Crlf => b"\r\n",
            LineEnding::Lf => b"\n",
            // Refused in `open`.
            LineEnding::Cr => b"\r",
        };
        let bom = self.bom_len;
        let path = target
            .map(Path::to_path_buf)
            .unwrap_or_else(|| self.path.clone());
        saras_file_service::atomic::write_atomic_streaming(&path, |out| {
            snap.write_to(out, bom, eol, cancel, progress)
        })?;
        let reopened = LargeFile::open(&path, reindex)?;
        let stamp = reopened.info.stamp;
        *self = reopened;
        Ok(stamp)
    }
}

/// Split the piece containing line `at` so a piece boundary falls there.
fn split_at(pieces: &mut Vec<Piece>, at: u64) {
    let mut pos = 0;
    for i in 0..pieces.len() {
        let len = pieces[i].len();
        if at > pos && at < pos + len {
            let k = at - pos;
            let (a, b) = match &pieces[i] {
                Piece::Original { start, count } => (
                    Piece::Original {
                        start: *start,
                        count: k,
                    },
                    Piece::Original {
                        start: start + k,
                        count: count - k,
                    },
                ),
                Piece::Added(lines) => (
                    Piece::Added(lines[..k as usize].to_vec()),
                    Piece::Added(lines[k as usize..].to_vec()),
                ),
            };
            pieces[i] = a;
            pieces.insert(i + 1, b);
            return;
        }
        pos += len;
    }
}

/// Indices of the pieces covering lines `from..to` (boundaries already split).
fn piece_range(pieces: &[Piece], from: u64, to: u64) -> (usize, usize) {
    let mut pos = 0;
    let mut first = pieces.len();
    let mut after = pieces.len();
    for (i, p) in pieces.iter().enumerate() {
        if pos >= from && first == pieces.len() {
            first = i;
        }
        if pos >= to {
            after = i;
            break;
        }
        pos += p.len();
    }
    (first.min(after), after)
}

fn merge_added(pieces: &mut Vec<Piece>) {
    let mut i = 0;
    while i + 1 < pieces.len() {
        if let (Piece::Added(_), Piece::Added(_)) = (&pieces[i], &pieces[i + 1]) {
            if let Piece::Added(next) = pieces.remove(i + 1) {
                if let Piece::Added(cur) = &mut pieces[i] {
                    cur.extend(next);
                }
            }
        } else {
            i += 1;
        }
    }
}

fn encode_line(line: &str, encoding: TextEncoding) -> CoreResult<Vec<u8>> {
    if encoding == TextEncoding::Utf8 {
        return Ok(line.as_bytes().to_vec());
    }
    let (bytes, _, unmappable) = detect::to_encoding_rs(encoding).encode(line);
    if unmappable {
        return Err(CoreError::Unencodable {
            encoding: format!("{encoding:?}"),
        });
    }
    Ok(bytes.into_owned())
}

fn decode_line(bytes: &[u8], encoding: TextEncoding) -> String {
    if encoding == TextEncoding::Utf8 {
        return String::from_utf8_lossy(bytes).into_owned();
    }
    detect::to_encoding_rs(encoding)
        .decode_without_bom_handling(bytes)
        .0
        .into_owned()
}

/// A consistent view of the document for reading, searching and saving,
/// independent of later edits.
pub struct Snapshot {
    path: PathBuf,
    encoding: TextEncoding,
    size: u64,
    index: SharedIndex,
    pieces: Vec<Piece>,
    /// Lines in the file on disk (known so far).
    total_original: u64,
}

impl Snapshot {
    pub fn total_lines(&self) -> u64 {
        self.pieces.iter().map(Piece::len).sum()
    }

    /// Byte offset where original line `line` starts (`size` past the end).
    fn offset_of(&self, file: &mut File, line: u64) -> CoreResult<u64> {
        let idx = self
            .index
            .read()
            .map_err(|e| CoreError::Internal(e.to_string()))?;
        if line >= idx.known_lines() && idx.done {
            return Ok(self.size);
        }
        let cp = (line / STRIDE) as usize;
        let mut offset = *idx
            .checkpoints
            .get(cp)
            .ok_or_else(|| CoreError::InvalidInput(format!("line {line} is not indexed yet")))?;
        drop(idx);
        let mut skip = line % STRIDE;
        if skip == 0 {
            return Ok(offset);
        }
        file.seek(SeekFrom::Start(offset)).map_err(io(&self.path))?;
        let mut reader = BufReader::with_capacity(256 * 1024, file);
        while skip > 0 {
            let buf = reader.fill_buf().map_err(io(&self.path))?;
            if buf.is_empty() {
                return Ok(self.size);
            }
            let mut consumed = buf.len();
            for i in memchr::memchr_iter(b'\n', buf) {
                skip -= 1;
                if skip == 0 {
                    consumed = i + 1;
                    break;
                }
            }
            offset += consumed as u64;
            reader.consume(consumed);
        }
        Ok(offset)
    }

    /// Call `f` for `count` lines starting at `start` (decoded, at most
    /// `max_bytes` each). Stops early if `f` returns false.
    pub fn for_each_line(
        &self,
        start: u64,
        count: u64,
        max_bytes: usize,
        f: impl FnMut(LargeLine) -> bool,
    ) -> CoreResult<()> {
        self.for_each_line_until_eof(start, count, max_bytes, None, f)
    }

    /// As [`Self::for_each_line`]. With `eof`, stops at the end of the file
    /// on disk and sets it (used while the index is still incomplete).
    pub fn for_each_line_until_eof(
        &self,
        start: u64,
        count: u64,
        max_bytes: usize,
        mut eof: Option<&mut bool>,
        mut f: impl FnMut(LargeLine) -> bool,
    ) -> CoreResult<()> {
        let stop_at_eof = eof.is_some();
        if count == 0 {
            return Ok(());
        }
        let mut file = File::open(&self.path).map_err(io(&self.path))?;
        let mut pos = 0u64;
        let mut remaining = count;
        let mut line = start;
        for piece in &self.pieces {
            let len = piece.len();
            if line >= pos + len {
                pos += len;
                continue;
            }
            let within = line - pos;
            let take = (len - within).min(remaining);
            match piece {
                Piece::Added(lines) => {
                    for l in &lines[within as usize..(within + take) as usize] {
                        if !f(LargeLine {
                            text: l.clone(),
                            truncated: 0,
                        }) {
                            return Ok(());
                        }
                    }
                }
                Piece::Original { start: orig, .. } => {
                    let offset = self.offset_of(&mut file, orig + within)?;
                    file.seek(SeekFrom::Start(offset)).map_err(io(&self.path))?;
                    let mut reader = BufReader::with_capacity(256 * 1024, &mut file);
                    for _ in 0..take {
                        if stop_at_eof && reader.fill_buf().map_err(io(&self.path))?.is_empty() {
                            if let Some(e) = eof.as_deref_mut() {
                                *e = true;
                            }
                            return Ok(());
                        }
                        let (bytes, extra) =
                            read_line_capped(&mut reader, max_bytes).map_err(io(&self.path))?;
                        if !f(LargeLine {
                            text: decode_line(&bytes, self.encoding),
                            truncated: extra,
                        }) {
                            return Ok(());
                        }
                    }
                }
            }
            remaining -= take;
            line += take;
            pos += len;
            if remaining == 0 {
                break;
            }
        }
        Ok(())
    }

    fn write_to(
        &self,
        out: &mut File,
        bom: u64,
        eol: &[u8],
        cancel: &AtomicBool,
        mut progress: impl FnMut(u64, u64),
    ) -> CoreResult<()> {
        let mut src = File::open(&self.path).map_err(io(&self.path))?;
        let tmp = PathBuf::from("temporary file");
        let mut out = std::io::BufWriter::with_capacity(1 << 20, out);
        let estimate = self.size;
        let mut written = 0u64;
        if bom > 0 {
            let mut b = vec![0u8; bom as usize];
            src.read_exact(&mut b).map_err(io(&self.path))?;
            out.write_all(&b).map_err(io(&tmp))?;
            written += bom;
        }
        let total = self.total_lines();
        let mut line_no = 0u64;
        // Whether the bytes written so far end in a line terminator.
        let mut at_line_start = true;
        let mut buf = vec![0u8; 1 << 20];
        for (i, piece) in self.pieces.iter().enumerate() {
            if cancel.load(Ordering::Relaxed) {
                return Err(CoreError::InvalidInput("the save was cancelled".into()));
            }
            let len = piece.len();
            if len == 0 {
                continue;
            }
            if !at_line_start {
                out.write_all(eol).map_err(io(&tmp))?;
                written += eol.len() as u64;
            }
            let is_last_piece = self.pieces[i + 1..].iter().all(|p| p.len() == 0);
            match piece {
                Piece::Added(lines) => {
                    for (k, l) in lines.iter().enumerate() {
                        let bytes = encode_line(l, self.encoding)?;
                        out.write_all(&bytes).map_err(io(&tmp))?;
                        written += bytes.len() as u64;
                        let last_line_of_doc = line_no + k as u64 + 1 == total;
                        if !last_line_of_doc {
                            out.write_all(eol).map_err(io(&tmp))?;
                            written += eol.len() as u64;
                        }
                    }
                    at_line_start = true;
                }
                Piece::Original { start, count } => {
                    let from = self.offset_of(&mut src, *start)?;
                    let includes_file_end = start + count >= self.total_original;
                    let mut to = if includes_file_end {
                        self.size
                    } else {
                        self.offset_of(&mut src, start + count)?
                    };
                    if is_last_piece && !includes_file_end {
                        // The document ends here, but this run ends with a
                        // terminator that belonged before the next line.
                        to -= terminator_len(&mut src, to).map_err(io(&self.path))?;
                    }
                    src.seek(SeekFrom::Start(from)).map_err(io(&self.path))?;
                    let mut left = to - from;
                    while left > 0 {
                        if cancel.load(Ordering::Relaxed) {
                            return Err(CoreError::InvalidInput("the save was cancelled".into()));
                        }
                        let n = (left as usize).min(buf.len());
                        src.read_exact(&mut buf[..n]).map_err(io(&self.path))?;
                        out.write_all(&buf[..n]).map_err(io(&tmp))?;
                        left -= n as u64;
                        written += n as u64;
                        progress(written, estimate);
                    }
                    at_line_start = !includes_file_end || is_last_piece;
                }
            }
            line_no += len;
            progress(written, estimate);
        }
        out.flush().map_err(io(&tmp))?;
        Ok(())
    }
}

/// Length of the line terminator that ends just before `end`.
fn terminator_len(file: &mut File, end: u64) -> std::io::Result<u64> {
    if end == 0 {
        return Ok(0);
    }
    let back = end.min(2);
    file.seek(SeekFrom::Start(end - back))?;
    let mut b = vec![0u8; back as usize];
    file.read_exact(&mut b)?;
    Ok(match b.as_slice() {
        [b'\r', b'\n'] => 2,
        [.., b'\n'] => 1,
        _ => 0,
    })
}

/// Read one line (without its terminator), keeping at most `max` bytes and
/// counting the rest.
fn read_line_capped(reader: &mut impl BufRead, max: usize) -> std::io::Result<(Vec<u8>, u64)> {
    let mut out = Vec::new();
    let mut extra = 0u64;
    loop {
        let buf = reader.fill_buf()?;
        if buf.is_empty() {
            break;
        }
        let (chunk, done) = match memchr::memchr(b'\n', buf) {
            Some(i) => (&buf[..=i], true),
            None => (buf, false),
        };
        let room = max.saturating_sub(out.len());
        if chunk.len() <= room {
            out.extend_from_slice(chunk);
        } else {
            out.extend_from_slice(&chunk[..room]);
            extra += (chunk.len() - room) as u64;
        }
        let n = chunk.len();
        reader.consume(n);
        if done {
            break;
        }
    }
    if extra == 0 {
        trim_eol(&mut out);
    }
    Ok((out, extra))
}
