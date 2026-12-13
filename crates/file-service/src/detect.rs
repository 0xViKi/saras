//! Content sniffing: BOMs, encodings, binary data and line endings.

use encoding_rs::Encoding;
use saras_core::{LineEnding, TextEncoding};

/// Bytes inspected when sniffing for binary content or a BOM-less UTF-16.
pub const SNIFF_LEN: usize = 8 * 1024;

/// Result of encoding detection.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Detected {
    pub encoding: TextEncoding,
    /// Length of the byte-order mark at the start of the data, 0 if none.
    pub bom_len: usize,
}

/// Detect the encoding of `bytes`: BOM first, then BOM-less UTF-16, then
/// strict UTF-8, then a statistical guess.
pub fn detect_encoding(bytes: &[u8]) -> Detected {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return Detected {
            encoding: TextEncoding::Utf8,
            bom_len: 3,
        };
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        return Detected {
            encoding: TextEncoding::Utf16le,
            bom_len: 2,
        };
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        return Detected {
            encoding: TextEncoding::Utf16be,
            bom_len: 2,
        };
    }
    if let Some(enc) = sniff_utf16_without_bom(&bytes[..bytes.len().min(SNIFF_LEN)]) {
        return Detected {
            encoding: enc,
            bom_len: 0,
        };
    }
    if std::str::from_utf8(bytes).is_ok() {
        return Detected {
            encoding: TextEncoding::Utf8,
            bom_len: 0,
        };
    }
    let mut detector = chardetng::EncodingDetector::new(chardetng::Iso2022JpDetection::Deny);
    detector.feed(bytes, true);
    let guess = detector.guess(None, chardetng::Utf8Detection::Deny);
    Detected {
        encoding: from_encoding_rs(guess),
        bom_len: 0,
    }
}

/// UTF-16 text in a Latin script has a zero byte in every other position.
fn sniff_utf16_without_bom(sample: &[u8]) -> Option<TextEncoding> {
    if sample.len() < 4 {
        return None;
    }
    let pairs = sample.len() / 2;
    let (mut even_zero, mut odd_zero) = (0usize, 0usize);
    for pair in sample.chunks_exact(2) {
        even_zero += usize::from(pair[0] == 0);
        odd_zero += usize::from(pair[1] == 0);
    }
    let high = pairs * 4 / 10;
    let low = pairs / 20;
    if odd_zero > high && even_zero <= low {
        Some(TextEncoding::Utf16le)
    } else if even_zero > high && odd_zero <= low {
        Some(TextEncoding::Utf16be)
    } else {
        None
    }
}

/// A file is treated as binary if its first bytes contain NUL, unless it is
/// UTF-16 (which legitimately contains NUL bytes).
pub fn looks_binary(bytes: &[u8], detected: Detected) -> bool {
    if matches!(
        detected.encoding,
        TextEncoding::Utf16le | TextEncoding::Utf16be
    ) {
        return false;
    }
    bytes[..bytes.len().min(SNIFF_LEN)].contains(&0)
}

pub fn to_encoding_rs(enc: TextEncoding) -> &'static Encoding {
    use encoding_rs as e;
    match enc {
        TextEncoding::Utf8 => e::UTF_8,
        TextEncoding::Utf16le => e::UTF_16LE,
        TextEncoding::Utf16be => e::UTF_16BE,
        TextEncoding::Windows1252 => e::WINDOWS_1252,
        TextEncoding::ShiftJis => e::SHIFT_JIS,
        TextEncoding::EucJp => e::EUC_JP,
        TextEncoding::Gbk => e::GBK,
        TextEncoding::Big5 => e::BIG5,
        TextEncoding::EucKr => e::EUC_KR,
        TextEncoding::Windows1251 => e::WINDOWS_1251,
        TextEncoding::Koi8R => e::KOI8_R,
    }
}

fn from_encoding_rs(enc: &'static Encoding) -> TextEncoding {
    TextEncoding::ALL
        .into_iter()
        .find(|t| to_encoding_rs(*t) == enc)
        .unwrap_or(TextEncoding::Windows1252)
}

/// Line-ending survey of a text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LineEndings {
    /// The most frequent terminator, or `None` if the text has no line breaks.
    pub dominant: Option<LineEnding>,
    /// More than one kind of terminator is present.
    pub mixed: bool,
}

pub fn detect_line_endings(text: &str) -> LineEndings {
    let (mut lf, mut crlf, mut cr) = (0usize, 0usize, 0usize);
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\r' if bytes.get(i + 1) == Some(&b'\n') => {
                crlf += 1;
                i += 1;
            }
            b'\r' => cr += 1,
            b'\n' => lf += 1,
            _ => {}
        }
        i += 1;
    }
    let kinds = [lf, crlf, cr].iter().filter(|&&n| n > 0).count();
    let dominant = if kinds == 0 {
        None
    } else if crlf >= lf && crlf >= cr {
        Some(LineEnding::Crlf)
    } else if lf >= cr {
        Some(LineEnding::Lf)
    } else {
        Some(LineEnding::Cr)
    };
    LineEndings {
        dominant,
        mixed: kinds > 1,
    }
}

/// Convert every terminator to `\n`.
pub fn normalize_to_lf(text: String) -> String {
    if !text.contains('\r') {
        return text;
    }
    text.replace("\r\n", "\n").replace('\r', "\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_boms() {
        assert_eq!(detect_encoding(b"\xEF\xBB\xBFhi").bom_len, 3);
        assert_eq!(
            detect_encoding(b"\xFF\xFEh\0").encoding,
            TextEncoding::Utf16le
        );
        assert_eq!(
            detect_encoding(b"\xFE\xFF\0h").encoding,
            TextEncoding::Utf16be
        );
    }

    #[test]
    fn detects_bomless_utf16() {
        let le: Vec<u8> = "hello world"
            .encode_utf16()
            .flat_map(|u| u.to_le_bytes())
            .collect();
        assert_eq!(detect_encoding(&le).encoding, TextEncoding::Utf16le);
        let be: Vec<u8> = "hello world"
            .encode_utf16()
            .flat_map(|u| u.to_be_bytes())
            .collect();
        assert_eq!(detect_encoding(&be).encoding, TextEncoding::Utf16be);
    }

    #[test]
    fn utf8_and_legacy() {
        assert_eq!(
            detect_encoding("héllo ✓".as_bytes()).encoding,
            TextEncoding::Utf8
        );
        // "café crème" in windows-1252
        let legacy = b"caf\xE9 cr\xE8me, d\xE9j\xE0 vu, na\xEFve";
        assert_eq!(detect_encoding(legacy).encoding, TextEncoding::Windows1252);
    }

    #[test]
    fn binary_detection() {
        let bin = b"\x89PNG\r\n\x1a\n\0\0\0";
        assert!(looks_binary(bin, detect_encoding(bin)));
        assert!(!looks_binary(b"plain", detect_encoding(b"plain")));
    }

    #[test]
    fn line_endings() {
        assert_eq!(detect_line_endings("a\nb\n").dominant, Some(LineEnding::Lf));
        assert_eq!(
            detect_line_endings("a\r\nb\r\n").dominant,
            Some(LineEnding::Crlf)
        );
        assert_eq!(detect_line_endings("a\rb\r").dominant, Some(LineEnding::Cr));
        let mixed = detect_line_endings("a\r\nb\r\nc\n");
        assert_eq!(mixed.dominant, Some(LineEnding::Crlf));
        assert!(mixed.mixed);
        assert_eq!(detect_line_endings("abc").dominant, None);
        assert_eq!(normalize_to_lf("a\r\nb\rc\n".into()), "a\nb\nc\n");
    }
}
