use crate::query::{CompiledQuery, SearchQuery};
use saras_core::{CoreError, CoreResult, FileStamp};
use saras_file_service::{read_text, write_text, ReadOptions, WriteRequest};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use ts_rs::TS;

/// A file to rewrite, with the stamp it had when it was searched.
#[derive(Debug, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ReplaceFile {
    pub path: String,
    pub stamp: FileStamp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum ReplaceOutcome {
    Replaced,
    /// The file changed after the search; it was left alone.
    Changed,
    /// Writing would alter more than the matches (mixed line endings, or
    /// bytes that do not decode), so the file was left alone.
    Unsafe,
    NoMatches,
    Failed,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ReplaceResult {
    pub path: String,
    pub outcome: ReplaceOutcome,
    pub replaced: u32,
    pub message: Option<String>,
}

/// Replace every match of `query` in each file, keeping its encoding, BOM
/// and line endings. A file is only written when it still has the stamp it
/// had when searched, so edits made since are never overwritten. Paths must
/// already be access-checked by the caller.
pub fn replace_in_files(
    query: &SearchQuery,
    files: &[(PathBuf, FileStamp)],
) -> CoreResult<Vec<ReplaceResult>> {
    let compiled = CompiledQuery::new(query)?;
    let Some(replacement) = compiled.replacement.clone() else {
        return Err(CoreError::InvalidInput("no replacement text given".into()));
    };
    let opts = ReadOptions {
        max_bytes: query.max_file_bytes,
        force_encoding: None,
    };
    Ok(files
        .iter()
        .map(|(path, stamp)| {
            let result = |outcome, replaced, message: Option<String>| ReplaceResult {
                path: path.to_string_lossy().into_owned(),
                outcome,
                replaced,
                message,
            };
            let doc = match read_text(path, opts) {
                Ok(doc) => doc,
                Err(e) => return result(ReplaceOutcome::Failed, 0, Some(e.to_string())),
            };
            if doc.stamp != *stamp {
                return result(ReplaceOutcome::Changed, 0, None);
            }
            if doc.mixed_line_endings {
                return result(
                    ReplaceOutcome::Unsafe,
                    0,
                    Some("the file has mixed line endings".into()),
                );
            }
            if doc.lossy {
                return result(
                    ReplaceOutcome::Unsafe,
                    0,
                    Some("the file has bytes that are not valid text".into()),
                );
            }
            let mut count = 0u32;
            let new_text =
                compiled
                    .regex
                    .replace_all(&doc.content, |caps: &regex::Captures<'_>| {
                        let whole = caps.get(0).map_or("", |m| m.as_str());
                        if whole.is_empty() {
                            return String::new();
                        }
                        count += 1;
                        let mut out = String::new();
                        caps.expand(&replacement, &mut out);
                        out
                    });
            if count == 0 {
                return result(ReplaceOutcome::NoMatches, 0, None);
            }
            let req = WriteRequest {
                content: new_text.into_owned(),
                encoding: doc.encoding,
                has_bom: doc.has_bom,
                line_ending: doc.line_ending,
                expected: Some(doc.stamp),
                overwrite: false,
            };
            match write_text(path, &req) {
                Ok(_) => result(ReplaceOutcome::Replaced, count, None),
                Err(e) if e.kind() == saras_core::ErrorKind::Conflict => {
                    result(ReplaceOutcome::Changed, 0, None)
                }
                Err(e) => result(ReplaceOutcome::Failed, 0, Some(e.to_string())),
            }
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use saras_file_service::stamp;
    use std::fs;

    fn query(pattern: &str, replacement: &str) -> SearchQuery {
        SearchQuery {
            pattern: pattern.into(),
            is_regex: true,
            case_sensitive: true,
            whole_word: false,
            include: vec![],
            exclude: vec![],
            use_ignore_files: true,
            include_hidden: false,
            replacement: Some(replacement.into()),
            max_results: 1000,
            max_file_bytes: 1 << 20,
        }
    }

    #[test]
    fn replaces_keeping_line_endings_and_bom() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("a.txt");
        fs::write(&p, b"\xEF\xBB\xBFold = 1\r\nold = 2\r\n").unwrap();
        let s = stamp(&p).unwrap();
        let r = replace_in_files(&query(r"old = (\d)", "new = $1"), &[(p.clone(), s)]).unwrap();
        assert_eq!(r[0].outcome, ReplaceOutcome::Replaced);
        assert_eq!(r[0].replaced, 2);
        assert_eq!(fs::read(&p).unwrap(), b"\xEF\xBB\xBFnew = 1\r\nnew = 2\r\n");
    }

    #[test]
    fn leaves_changed_and_unsafe_files_alone() {
        let d = tempfile::tempdir().unwrap();
        let a = d.path().join("a.txt");
        fs::write(&a, "x").unwrap();
        let stale = FileStamp {
            modified_ms: 1,
            size: 1,
        };
        let mixed = d.path().join("m.txt");
        fs::write(&mixed, "x\r\nx\nx\n").unwrap();
        let none = d.path().join("n.txt");
        fs::write(&none, "y").unwrap();
        let r = replace_in_files(
            &query("x", "z"),
            &[
                (a.clone(), stale),
                (mixed.clone(), stamp(&mixed).unwrap()),
                (none.clone(), stamp(&none).unwrap()),
            ],
        )
        .unwrap();
        let outcomes: Vec<_> = r.iter().map(|r| r.outcome).collect();
        assert_eq!(
            outcomes,
            [
                ReplaceOutcome::Changed,
                ReplaceOutcome::Unsafe,
                ReplaceOutcome::NoMatches
            ]
        );
        assert_eq!(fs::read_to_string(&a).unwrap(), "x");
        assert_eq!(fs::read_to_string(&mixed).unwrap(), "x\r\nx\nx\n");
    }
}
