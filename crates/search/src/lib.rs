//! Workspace text search and replace.
//!
//! Patterns use the Rust `regex` crate's syntax, which runs in time linear
//! in the input: there are no backreferences or look-around, so no pattern
//! can make a search run away. Files are decoded with the same encoding
//! detection as the editor and searched with `\n` line endings, so match
//! positions are the positions the editor shows.

mod query;
mod replace;
mod search;

pub use query::{CompiledQuery, SearchQuery, MAX_PATTERN_LEN};
pub use replace::{replace_in_files, ReplaceFile, ReplaceOutcome, ReplaceResult};
pub use search::{search, FileMatches, SearchMatch, SearchOverride, SearchSummary};
