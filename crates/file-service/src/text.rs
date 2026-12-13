//! Reading files into editor text and writing editor text back.
//!
//! Editor text always uses `\n`. The original encoding, BOM and dominant
//! line ending are reported on read and must be passed back on write, so a
//! round trip without edits reproduces the file byte for byte (except for
//! files with mixed line endings, which are normalised to the dominant one;
//! the UI reports this before saving).

use crate::detect::{self, Detected};
use saras_core::{CoreError, CoreResult, FileStamp, LineEnding, TextEncoding};
use serde::{Deserialize, Serialize};
use std::path::Path;
use ts_rs::TS;

/// Files above this size are refused by the standard editor. Large-file
/// mode, which streams instead of loading, is a separate code path.
pub const DEFAULT_MAX_BYTES: u64 = 32 * 1024 * 1024;

#[derive(Debug, Clone, Copy)]
pub struct ReadOptions {
    pub max_bytes: u64,
    /// Decode as this encoding instead of detecting one ("Reopen with
    /// encoding").
    pub force_encoding: Option<TextEncoding>,
}

impl Default for ReadOptions {
    fn default() -> Self {
        Self {
            max_bytes: DEFAULT_MAX_BYTES,
            force_encoding: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TextDocument {
    pub path: String,
    /// Content with every line terminator converted to `\n`.
    pub content: String,
    pub encoding: TextEncoding,
    pub has_bom: bool,
    /// Dominant line ending, or the platform default for single-line files.
    pub line_ending: LineEnding,
    pub mixed_line_endings: bool,
    /// The bytes were not valid in the detected encoding and were replaced
    /// with U+FFFD. Saving would not reproduce the original bytes.
    pub lossy: bool,
    /// The file is not writable by the current user.
    pub read_only: bool,
    pub stamp: FileStamp,
}

pub fn read_text(path: &Path, opts: ReadOptions) -> CoreResult<TextDocument> {
    let meta = std::fs::metadata(path).map_err(|e| CoreError::io(path, e))?;
    if meta.is_dir() {
        return Err(CoreError::InvalidPath(format!(
            "{} is a directory",
            path.display()
        )));
    }
    if meta.len() > opts.max_bytes {
        return Err(CoreError::TooLarge {
            path: path.to_path_buf(),
            size: meta.len(),
            limit: opts.max_bytes,
        });
    }
    let bytes = std::fs::read(path).map_err(|e| CoreError::io(path, e))?;
    let detected = match opts.force_encoding {
        Some(encoding) => {
            let auto = detect::detect_encoding(&bytes);
            let bom_len = if auto.encoding == encoding {
                auto.bom_len
            } else {
                0
            };
            Detected { encoding, bom_len }
        }
        None => detect::detect_encoding(&bytes),
    };
    if opts.force_encoding.is_none() && detect::looks_binary(&bytes, detected) {
        return Err(CoreError::Binary(path.to_path_buf()));
    }
    let (content, lossy) = decode(&bytes[detected.bom_len..], detected.encoding);
    let endings = detect::detect_line_endings(&content);
    Ok(TextDocument {
        path: path.to_string_lossy().into_owned(),
        content: detect::normalize_to_lf(content),
        encoding: detected.encoding,
        has_bom: detected.bom_len > 0,
        line_ending: endings.dominant.unwrap_or_else(LineEnding::native),
        mixed_line_endings: endings.mixed,
        lossy,
        read_only: meta.permissions().readonly(),
        stamp: crate::stamp_from_metadata(&meta),
    })
}

fn decode(bytes: &[u8], encoding: TextEncoding) -> (String, bool) {
    let (text, had_errors) = detect::to_encoding_rs(encoding).decode_without_bom_handling(bytes);
    (text.into_owned(), had_errors)
}

#[derive(Debug, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WriteRequest {
    /// Editor text using `\n` line breaks.
    pub content: String,
    pub encoding: TextEncoding,
    pub has_bom: bool,
    pub line_ending: LineEnding,
    /// The stamp the file had when it was opened or last saved. If the file
    /// on disk no longer matches it, the write fails with `Conflict` unless
    /// `overwrite` is set. `None` for a new file.
    #[ts(optional)]
    pub expected: Option<FileStamp>,
    #[serde(default)]
    pub overwrite: bool,
}

pub fn write_text(path: &Path, req: &WriteRequest) -> CoreResult<FileStamp> {
    if !req.overwrite {
        if let Some(expected) = req.expected {
            match crate::stamp(path) {
                Ok(current) if current != expected => {
                    return Err(CoreError::Conflict(path.to_path_buf()))
                }
                // Deleted since opening: writing recreates it, which is what
                // the user asked for by saving.
                Ok(_) | Err(CoreError::NotFound(_)) => {}
                Err(e) => return Err(e),
            }
        }
    }
    let bytes = encode(&req.content, req.encoding, req.has_bom, req.line_ending)?;
    crate::atomic::write_atomic(path, &bytes)
}

/// Encode editor text for disk. Fails rather than substituting characters
/// that the target encoding cannot represent.
pub fn encode(
    content: &str,
    encoding: TextEncoding,
    has_bom: bool,
    line_ending: LineEnding,
) -> CoreResult<Vec<u8>> {
    let text: std::borrow::Cow<'_, str> = match line_ending {
        LineEnding::Lf => content.into(),
        other => content.replace('\n', other.as_str()).into(),
    };
    let mut out = Vec::with_capacity(text.len() + 3);
    match encoding {
        TextEncoding::Utf8 => {
            if has_bom {
                out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
            }
            out.extend_from_slice(text.as_bytes());
        }
        // encoding_rs only decodes UTF-16, so encode it here.
        TextEncoding::Utf16le => {
            if has_bom {
                out.extend_from_slice(&[0xFF, 0xFE]);
            }
            out.extend(text.encode_utf16().flat_map(u16::to_le_bytes));
        }
        TextEncoding::Utf16be => {
            if has_bom {
                out.extend_from_slice(&[0xFE, 0xFF]);
            }
            out.extend(text.encode_utf16().flat_map(u16::to_be_bytes));
        }
        legacy => {
            let (bytes, _, unmappable) = detect::to_encoding_rs(legacy).encode(&text);
            if unmappable {
                return Err(CoreError::Unencodable {
                    encoding: legacy.label().to_string(),
                });
            }
            out.extend_from_slice(&bytes);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use saras_core::ErrorKind;
    use std::fs;

    fn roundtrip(bytes: &[u8]) {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("f");
        fs::write(&p, bytes).unwrap();
        let doc = read_text(&p, ReadOptions::default()).unwrap();
        assert!(!doc.lossy);
        let req = WriteRequest {
            content: doc.content.clone(),
            encoding: doc.encoding,
            has_bom: doc.has_bom,
            line_ending: doc.line_ending,
            expected: Some(doc.stamp),
            overwrite: false,
        };
        write_text(&p, &req).unwrap();
        assert_eq!(
            fs::read(&p).unwrap(),
            bytes,
            "round trip changed {:?}",
            doc.encoding
        );
    }

    #[test]
    fn round_trips_are_byte_exact() {
        roundtrip(b"plain\nlf\n");
        roundtrip(b"windows\r\ncrlf\r\n");
        roundtrip(b"old mac\rcr\r");
        roundtrip("\u{FEFF}bom ✓\n".as_bytes());
        roundtrip(b"\xFF\xFEh\0i\0\r\0\n\0");
        roundtrip(b"\xFE\xFF\0h\0i");
        roundtrip(b"caf\xE9 cr\xE8me, d\xE9j\xE0 vu, na\xEFve\r\n");
        roundtrip(b"");
    }

    #[test]
    fn content_is_normalised_to_lf() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("f");
        fs::write(&p, b"a\r\nb\r\nc\n").unwrap();
        let doc = read_text(&p, ReadOptions::default()).unwrap();
        assert_eq!(doc.content, "a\nb\nc\n");
        assert_eq!(doc.line_ending, LineEnding::Crlf);
        assert!(doc.mixed_line_endings);
    }

    #[test]
    fn refuses_binary_and_large_files() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("bin");
        fs::write(&p, b"\x89PNG\0\0").unwrap();
        assert_eq!(
            read_text(&p, ReadOptions::default()).unwrap_err().kind(),
            ErrorKind::Binary
        );
        let opts = ReadOptions {
            max_bytes: 3,
            force_encoding: None,
        };
        fs::write(&p, b"abcd").unwrap();
        assert_eq!(read_text(&p, opts).unwrap_err().kind(), ErrorKind::TooLarge);
    }

    #[test]
    fn flags_lossy_decoding() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("f");
        fs::write(&p, b"ok \xFF\xFE bad").unwrap();
        let opts = ReadOptions {
            force_encoding: Some(TextEncoding::Utf8),
            ..Default::default()
        };
        assert!(read_text(&p, opts).unwrap().lossy);
    }

    #[test]
    fn detects_external_modification() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("f");
        fs::write(&p, b"one").unwrap();
        let doc = read_text(&p, ReadOptions::default()).unwrap();
        fs::write(&p, b"changed elsewhere").unwrap();
        let mut req = WriteRequest {
            content: "mine".into(),
            encoding: doc.encoding,
            has_bom: false,
            line_ending: LineEnding::Lf,
            expected: Some(doc.stamp),
            overwrite: false,
        };
        assert_eq!(
            write_text(&p, &req).unwrap_err().kind(),
            ErrorKind::Conflict
        );
        assert_eq!(fs::read(&p).unwrap(), b"changed elsewhere");
        req.overwrite = true;
        write_text(&p, &req).unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"mine");
    }

    #[test]
    fn refuses_unencodable_text() {
        let err = encode(
            "snowman ☃",
            TextEncoding::Windows1252,
            false,
            LineEnding::Lf,
        );
        assert_eq!(err.unwrap_err().kind(), ErrorKind::Unencodable);
    }
}
