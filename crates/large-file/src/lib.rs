//! Large-file mode.
//!
//! Files too big for the standard editor are never loaded whole. Instead:
//!
//! * a background thread builds a **sparse line index**: the byte offset of
//!   every [`STRIDE`]th line, so memory stays small (about 8 bytes per 1,024
//!   lines) and any line is found with one seek and a short scan;
//! * the viewer asks for the lines it shows ([`LargeFile::read_lines`]);
//! * edits go into a **line-level piece table** ([`LargeFile::replace_lines`]):
//!   untouched runs of the original file stay on disk, edited lines live in
//!   memory;
//! * saving **streams** the pieces into a temporary file with progress and
//!   renames it over the original ([`LargeFile::save`]);
//! * search **streams** through the document and can be cancelled.
//!
//! Lines are split on `\n` bytes, which is correct for UTF-8 and the
//! ASCII-compatible legacy encodings Saras supports. UTF-16 files are not
//! supported in this mode.

mod doc;
mod index;
mod search;

pub use doc::{
    LargeFile, LargeFileInfo, LargeLine, LineEditOutcome, LinesChunk, Snapshot, MAX_LINE_BYTES,
};
pub use index::{IndexProgress, STRIDE};
pub use search::{search, LargeMatch, LargeSearchQuery, LargeSearchSummary};

#[cfg(test)]
mod tests;
