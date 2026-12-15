//! Opening and saving files, independent of the UI.
//!
//! Reading and writing go through `saras-file-service`, the same code the
//! Tauri app uses: encoding detection (BOMs, UTF-16, legacy encodings),
//! line-ending detection, atomic writes, and a conflict check against the
//! file's stamp so a file changed by another program is never silently
//! overwritten.

use saras_core::{CoreError, FileStamp, LineEnding, TextEncoding};
use saras_file_service::text::{
    read_text, write_text, ReadOptions, WriteRequest, DEFAULT_MAX_BYTES,
};
use std::path::{Path, PathBuf};

/// How a file was stored on disk, kept so that saving writes it back the
/// same way.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileFormat {
    pub encoding: TextEncoding,
    pub has_bom: bool,
    pub line_ending: LineEnding,
    /// The file had both LF and CRLF; saving uses `line_ending` for all.
    pub mixed_line_endings: bool,
    /// Some bytes were not valid in the encoding and were replaced.
    pub lossy: bool,
    pub read_only: bool,
}

impl Default for FileFormat {
    fn default() -> Self {
        Self {
            encoding: TextEncoding::Utf8,
            has_bom: false,
            line_ending: LineEnding::native(),
            mixed_line_endings: false,
            lossy: false,
            read_only: false,
        }
    }
}

/// The result of opening a path.
pub enum Opened {
    /// Text for the editor, with `\n` line breaks.
    Text {
        content: String,
        format: FileFormat,
        stamp: FileStamp,
    },
    /// Too big for the editor: shown in the large-file viewer.
    Large,
}

/// Files above this size open in the large-file viewer.
pub const EDITOR_LIMIT: u64 = DEFAULT_MAX_BYTES;

pub fn open(path: &Path) -> Result<Opened, String> {
    match read_text(
        path,
        ReadOptions {
            max_bytes: EDITOR_LIMIT,
            ..ReadOptions::default()
        },
    ) {
        Ok(doc) => Ok(Opened::Text {
            content: doc.content,
            format: FileFormat {
                encoding: doc.encoding,
                has_bom: doc.has_bom,
                line_ending: doc.line_ending,
                mixed_line_endings: doc.mixed_line_endings,
                lossy: doc.lossy,
                read_only: doc.read_only,
            },
            stamp: doc.stamp,
        }),
        Err(CoreError::TooLarge { .. }) => Ok(Opened::Large),
        Err(CoreError::Binary(_)) => {
            Err("This looks like a binary file. The native app has no hex viewer yet.".into())
        }
        Err(e) => Err(e.to_string()),
    }
}

/// Why a save did not happen.
#[derive(Debug, PartialEq)]
pub enum SaveError {
    /// The file changed on disk since it was opened or last saved.
    Conflict,
    Other(String),
}

/// Write `content` (with `\n` line breaks) to `path` in `format`. With
/// `expected` set, refuses if the file on disk changed since then, unless
/// `overwrite` is true.
pub fn save(
    path: &Path,
    content: &str,
    format: &FileFormat,
    expected: Option<FileStamp>,
    overwrite: bool,
) -> Result<FileStamp, SaveError> {
    let req = WriteRequest {
        content: content.to_string(),
        encoding: format.encoding,
        has_bom: format.has_bom,
        line_ending: format.line_ending,
        expected,
        overwrite,
    };
    write_text(path, &req).map_err(|e| match e {
        CoreError::Conflict(_) => SaveError::Conflict,
        e => SaveError::Other(e.to_string()),
    })
}

/// The highlighter's language name for a file, by name and extension.
pub fn language_for(path: &Path) -> &'static str {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match name.as_str() {
        "makefile" | "gnumakefile" => return "make",
        "cmakelists.txt" => return "cmake",
        "cargo.lock" => return "toml",
        _ => {}
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "rs" => "rust",
        "js" | "mjs" | "cjs" | "jsx" => "javascript",
        "ts" | "mts" | "cts" => "typescript",
        "tsx" => "tsx",
        "json" | "jsonc" | "json5" | "excalidraw" | "sboard" => "json",
        "py" | "pyi" => "python",
        "go" => "go",
        "c" | "h" => "c",
        "cc" | "cpp" | "cxx" | "hpp" | "hh" | "hxx" => "cpp",
        "cs" => "csharp",
        "java" => "java",
        "kt" | "kts" => "kotlin",
        "rb" => "ruby",
        "php" => "php",
        "swift" => "swift",
        "scala" => "scala",
        "lua" => "lua",
        "zig" => "zig",
        "ex" | "exs" => "elixir",
        "sh" | "bash" | "zsh" => "bash",
        "sql" => "sql",
        "html" | "htm" => "html",
        "css" | "scss" => "css",
        "md" | "markdown" | "mdx" => "markdown",
        "toml" => "toml",
        "yaml" | "yml" => "yaml",
        "proto" => "proto",
        "graphql" | "gql" => "graphql",
        "diff" | "patch" => "diff",
        "mk" => "make",
        _ => "text",
    }
}

/// A user-facing name for the status bar.
/// Every language name `language_for` returns.
const LANGUAGES: &[&str] = &[
    "rust",
    "javascript",
    "typescript",
    "tsx",
    "json",
    "python",
    "go",
    "c",
    "cpp",
    "csharp",
    "java",
    "kotlin",
    "ruby",
    "php",
    "swift",
    "scala",
    "lua",
    "zig",
    "elixir",
    "bash",
    "sql",
    "html",
    "css",
    "markdown",
    "toml",
    "yaml",
    "proto",
    "graphql",
    "diff",
    "make",
    "cmake",
];

/// A stored language name back as the static name (plain text if unknown).
pub fn language_for_name(name: &str) -> &'static str {
    LANGUAGES
        .iter()
        .copied()
        .find(|l| *l == name)
        .unwrap_or("text")
}

pub fn language_label(language: &str) -> &'static str {
    match language {
        "rust" => "Rust",
        "javascript" => "JavaScript",
        "typescript" => "TypeScript",
        "tsx" => "TSX",
        "json" => "JSON",
        "python" => "Python",
        "go" => "Go",
        "c" => "C",
        "cpp" => "C++",
        "csharp" => "C#",
        "java" => "Java",
        "kotlin" => "Kotlin",
        "ruby" => "Ruby",
        "php" => "PHP",
        "swift" => "Swift",
        "scala" => "Scala",
        "lua" => "Lua",
        "zig" => "Zig",
        "elixir" => "Elixir",
        "bash" => "Shell",
        "sql" => "SQL",
        "html" => "HTML",
        "css" => "CSS",
        "markdown" => "Markdown",
        "toml" => "TOML",
        "yaml" => "YAML",
        "proto" => "Protocol Buffers",
        "graphql" => "GraphQL",
        "diff" => "Diff",
        "make" => "Makefile",
        "cmake" => "CMake",
        _ => "Plain Text",
    }
}

pub fn encoding_label(format: &FileFormat) -> String {
    let name = match format.encoding {
        TextEncoding::Utf8 => "UTF-8",
        TextEncoding::Utf16le => "UTF-16 LE",
        TextEncoding::Utf16be => "UTF-16 BE",
        TextEncoding::Windows1252 => "Windows-1252",
        TextEncoding::ShiftJis => "Shift JIS",
        TextEncoding::EucJp => "EUC-JP",
        TextEncoding::Gbk => "GBK",
        TextEncoding::Big5 => "Big5",
        TextEncoding::EucKr => "EUC-KR",
        TextEncoding::Windows1251 => "Windows-1251",
        TextEncoding::Koi8R => "KOI8-R",
    };
    if format.has_bom {
        format!("{name} with BOM")
    } else {
        name.to_string()
    }
}

pub fn line_ending_label(le: LineEnding) -> &'static str {
    match le {
        LineEnding::Crlf => "CRLF",
        _ => "LF",
    }
}

/// Paths named on the command line: options are skipped unless after
/// `--`; relative paths are taken from `cwd`.
pub fn parse_args(args: impl IntoIterator<Item = std::ffi::OsString>, cwd: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut only_paths = false;
    for arg in args {
        if !only_paths {
            if arg == "--" {
                only_paths = true;
                continue;
            }
            if arg.to_string_lossy().starts_with('-') {
                continue;
            }
        }
        if arg.is_empty() {
            continue;
        }
        let p = PathBuf::from(arg);
        let p = if p.is_absolute() { p } else { cwd.join(p) };
        out.push(std::fs::canonicalize(&p).unwrap_or(p));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(o: Opened) -> (String, FileFormat, FileStamp) {
        match o {
            Opened::Text {
                content,
                format,
                stamp,
            } => (content, format, stamp),
            Opened::Large => panic!("expected text"),
        }
    }

    #[test]
    fn round_trips_crlf_and_bom() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("a.txt");
        std::fs::write(&p, b"\xEF\xBB\xBFone\r\ntwo\r\n").unwrap();
        let (content, format, stamp) = text(open(&p).unwrap());
        assert_eq!(content, "one\ntwo\n");
        assert!(format.has_bom);
        assert_eq!(format.line_ending, LineEnding::Crlf);
        save(&p, "one\ntwo\nthree\n", &format, Some(stamp), false).unwrap();
        assert_eq!(
            std::fs::read(&p).unwrap(),
            b"\xEF\xBB\xBFone\r\ntwo\r\nthree\r\n"
        );
    }

    #[test]
    fn utf16_is_preserved() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("u16.txt");
        let mut bytes = vec![0xFF, 0xFE];
        for u in "héllo\n".encode_utf16() {
            bytes.extend_from_slice(&u.to_le_bytes());
        }
        std::fs::write(&p, &bytes).unwrap();
        let (content, format, stamp) = text(open(&p).unwrap());
        assert_eq!(content, "héllo\n");
        assert_eq!(format.encoding, TextEncoding::Utf16le);
        save(&p, &content, &format, Some(stamp), false).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), bytes);
    }

    #[test]
    fn refuses_to_overwrite_an_externally_changed_file() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("a.txt");
        std::fs::write(&p, "original\n").unwrap();
        let (_, format, stamp) = text(open(&p).unwrap());
        // Another program rewrites the file (different size, so the stamp
        // differs even on coarse-grained file systems).
        std::fs::write(&p, "changed elsewhere, longer\n").unwrap();
        assert_eq!(
            save(&p, "mine\n", &format, Some(stamp), false),
            Err(SaveError::Conflict)
        );
        assert_eq!(
            std::fs::read_to_string(&p).unwrap(),
            "changed elsewhere, longer\n"
        );
        // Only an explicit overwrite replaces it.
        save(&p, "mine\n", &format, Some(stamp), true).unwrap();
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "mine\n");
    }

    #[test]
    fn large_and_binary_files() {
        let d = tempfile::tempdir().unwrap();
        let big = d.path().join("big.txt");
        let f = std::fs::File::create(&big).unwrap();
        f.set_len(EDITOR_LIMIT + 1).unwrap();
        assert!(matches!(open(&big), Ok(Opened::Large)));
        let bin = d.path().join("b.bin");
        std::fs::write(&bin, [0u8, 1, 2, 0, 0, 0, 7, 8, 0, 0]).unwrap();
        assert!(open(&bin).is_err());
    }

    #[test]
    fn languages_by_name_and_extension() {
        assert_eq!(language_for(Path::new("/x/main.rs")), "rust");
        assert_eq!(language_for(Path::new("/x/Makefile")), "make");
        assert_eq!(language_for(Path::new("/x/A.TSX")), "tsx");
        assert_eq!(language_for(Path::new("/x/notes")), "text");
        assert_eq!(language_label("rust"), "Rust");
    }

    #[test]
    fn args() {
        let got = parse_args(
            ["a.txt", "--flag", "--", "-b.txt"].map(std::ffi::OsString::from),
            Path::new("/w"),
        );
        assert_eq!(
            got,
            vec![PathBuf::from("/w/a.txt"), PathBuf::from("/w/-b.txt")]
        );
    }
}
