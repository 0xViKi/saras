//! File inspection for the encoding inspector and hex viewer: streams the
//! whole file once, so it works on files of any size.

use crate::detect;
use saras_core::{CoreError, CoreResult, TextEncoding};
use serde::Serialize;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use ts_rs::TS;

/// Largest range `read_bytes` returns.
pub const MAX_READ_BYTES: u64 = 1 << 20;

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FileInspection {
    #[ts(type = "number")]
    pub size: u64,
    /// What the editor would open the file as.
    pub encoding: TextEncoding,
    pub bom: Option<String>,
    /// The first 8 KB look like binary data (NUL bytes outside UTF-16).
    pub binary: bool,
    /// Every byte of the file is valid UTF-8.
    pub valid_utf8: bool,
    /// The file has bytes above 0x7F (it is not plain ASCII).
    pub non_ascii: bool,
    #[ts(type = "number")]
    pub lf: u64,
    #[ts(type = "number")]
    pub crlf: u64,
    #[ts(type = "number")]
    pub cr: u64,
    #[ts(type = "number")]
    pub nul_bytes: u64,
    /// Offset of the first byte that is not valid UTF-8, if any.
    #[ts(type = "number | null")]
    pub first_invalid_utf8: Option<u64>,
}

pub fn inspect(path: &Path, cancel: &AtomicBool) -> CoreResult<FileInspection> {
    let io = |e| CoreError::io(path, e);
    let mut file = File::open(path).map_err(io)?;
    let size = file.metadata().map_err(io)?.len();
    let mut head = vec![0u8; (64 * 1024).min(size as usize)];
    file.read_exact(&mut head).map_err(io)?;
    let detected = detect::detect_encoding(&head);
    let bom = match (detected.bom_len, detected.encoding) {
        (0, _) => None,
        (_, TextEncoding::Utf8) => Some("UTF-8 (EF BB BF)".into()),
        (_, TextEncoding::Utf16le) => Some("UTF-16 LE (FF FE)".into()),
        (_, _) => Some("UTF-16 BE (FE FF)".into()),
    };
    let binary = detect::looks_binary(&head, detected);
    file.seek(SeekFrom::Start(0)).map_err(io)?;

    let mut out = FileInspection {
        size,
        encoding: detected.encoding,
        bom,
        binary,
        valid_utf8: true,
        non_ascii: false,
        lf: 0,
        crlf: 0,
        cr: 0,
        nul_bytes: 0,
        first_invalid_utf8: None,
    };
    let mut buf = vec![0u8; 1 << 20];
    let mut carry: Vec<u8> = Vec::new();
    let mut prev_cr = false;
    let mut offset = 0u64;
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(CoreError::InvalidInput("cancelled".into()));
        }
        let n = file.read(&mut buf).map_err(io)?;
        if n == 0 {
            break;
        }
        let chunk = &buf[..n];
        out.nul_bytes += memchr::memchr_iter(0, chunk).count() as u64;
        out.non_ascii |= chunk.iter().any(|b| *b >= 0x80);
        for b in chunk {
            match b {
                b'\n' if prev_cr => out.crlf += 1,
                b'\n' => out.lf += 1,
                _ if prev_cr => out.cr += 1,
                _ => {}
            }
            prev_cr = *b == b'\r';
        }
        if out.valid_utf8 {
            let start = offset - carry.len() as u64;
            carry.extend_from_slice(chunk);
            match std::str::from_utf8(&carry) {
                Ok(_) => carry.clear(),
                Err(e) if e.error_len().is_none() => {
                    carry.drain(..e.valid_up_to());
                }
                Err(e) => {
                    out.valid_utf8 = false;
                    out.first_invalid_utf8 = Some(start + e.valid_up_to() as u64);
                    carry.clear();
                }
            }
        }
        offset += n as u64;
    }
    if prev_cr {
        out.cr += 1;
    }
    if out.valid_utf8 && !carry.is_empty() {
        out.valid_utf8 = false;
        out.first_invalid_utf8 = Some(offset - carry.len() as u64);
    }
    Ok(out)
}

/// Read up to `len` bytes at `offset` (for the hex viewer).
pub fn read_bytes(path: &Path, offset: u64, len: u64) -> CoreResult<Vec<u8>> {
    let io = |e| CoreError::io(path, e);
    let mut file = File::open(path).map_err(io)?;
    let size = file.metadata().map_err(io)?.len();
    let len = len.min(MAX_READ_BYTES).min(size.saturating_sub(offset));
    file.seek(SeekFrom::Start(offset)).map_err(io)?;
    let mut out = vec![0u8; len as usize];
    file.read_exact(&mut out).map_err(io)?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_line_endings_and_finds_invalid_utf8() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("f.txt");
        std::fs::write(&p, b"a\r\nb\nc\rd\xffe\r").unwrap();
        let r = inspect(&p, &AtomicBool::new(false)).unwrap();
        assert_eq!((r.lf, r.crlf, r.cr), (1, 1, 2));
        assert!(!r.valid_utf8);
        assert_eq!(r.first_invalid_utf8, Some(8));
        assert!(r.non_ascii);

        std::fs::write(&p, "\u{feff}héllo ✓\n".as_bytes()).unwrap();
        let r = inspect(&p, &AtomicBool::new(false)).unwrap();
        assert!(r.valid_utf8);
        assert!(r.bom.is_some());
        assert_eq!(read_bytes(&p, 3, 2).unwrap(), b"h\xc3");
        assert_eq!(read_bytes(&p, 100, 10).unwrap(), b"");
    }
}
