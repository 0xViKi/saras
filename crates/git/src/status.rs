//! Parsing `git status --porcelain=v2 --branch -z`.

use serde::Serialize;
use ts_rs::TS;

/// The state of a path in the index or the working tree, as one letter of
/// git's two-letter status code.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum GitFileState {
    Unmodified,
    Modified,
    TypeChanged,
    Added,
    Deleted,
    Renamed,
    Copied,
    Unmerged,
    Untracked,
    Ignored,
}

impl GitFileState {
    fn from_code(c: u8) -> Self {
        match c {
            b'M' => Self::Modified,
            b'T' => Self::TypeChanged,
            b'A' => Self::Added,
            b'D' => Self::Deleted,
            b'R' => Self::Renamed,
            b'C' => Self::Copied,
            b'U' => Self::Unmerged,
            _ => Self::Unmodified,
        }
    }
}

/// One changed path. Paths are relative to the repository root, with `/`
/// separators on every platform.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitChange {
    pub path: String,
    /// The path before a rename or copy.
    pub orig_path: Option<String>,
    pub index: GitFileState,
    pub worktree: GitFileState,
    /// Both sides changed it in a merge, rebase or cherry-pick.
    pub conflict: bool,
    /// A submodule (its own changes are not listed).
    pub submodule: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum GitOperation {
    Merge,
    Rebase,
    CherryPick,
    Revert,
    Bisect,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitStatus {
    pub root: String,
    /// The checked-out branch; None when HEAD is detached.
    pub branch: Option<String>,
    /// Commit id of HEAD; None before the first commit.
    pub head: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub stash: u32,
    pub operation: Option<GitOperation>,
    pub changes: Vec<GitChange>,
    /// More changes exist than were listed.
    pub truncated: bool,
}

/// Parse NUL-separated porcelain v2 output (with `--branch --show-stash`).
/// At most `limit` changes are kept.
pub fn parse_status(out: &[u8], limit: usize) -> GitStatus {
    let mut st = GitStatus::default();
    let mut records = out.split(|b| *b == 0).filter(|r| !r.is_empty());
    while let Some(rec) = records.next() {
        let text = String::from_utf8_lossy(rec);
        match rec[0] {
            b'#' => header(&mut st, &text),
            b'1' => {
                // 1 XY sub mH mI mW hH hI path
                let f: Vec<&str> = text.splitn(9, ' ').collect();
                if f.len() == 9 {
                    push(&mut st, change(f[1], f[2], f[8], None), limit);
                }
            }
            b'2' => {
                // 2 XY sub mH mI mW hH hI Xscore path NUL origPath
                let f: Vec<&str> = text.splitn(10, ' ').collect();
                let orig = records
                    .next()
                    .map(|r| String::from_utf8_lossy(r).into_owned());
                if f.len() == 10 {
                    push(&mut st, change(f[1], f[2], f[9], orig), limit);
                }
            }
            b'u' => {
                // u XY sub m1 m2 m3 mW h1 h2 h3 path
                let f: Vec<&str> = text.splitn(11, ' ').collect();
                if f.len() == 11 {
                    let mut c = change(f[1], f[2], f[10], None);
                    c.conflict = true;
                    push(&mut st, c, limit);
                }
            }
            b'?' => {
                if let Some(path) = text.strip_prefix("? ") {
                    let c = GitChange {
                        path: path.to_string(),
                        orig_path: None,
                        index: GitFileState::Untracked,
                        worktree: GitFileState::Untracked,
                        conflict: false,
                        submodule: false,
                    };
                    push(&mut st, c, limit);
                }
            }
            _ => {}
        }
    }
    st
}

fn push(st: &mut GitStatus, c: GitChange, limit: usize) {
    if st.changes.len() < limit {
        st.changes.push(c);
    } else {
        st.truncated = true;
    }
}

fn header(st: &mut GitStatus, line: &str) {
    let mut parts = line.splitn(3, ' ');
    let _hash = parts.next();
    let key = parts.next().unwrap_or("");
    let value = parts.next().unwrap_or("").trim();
    match key {
        "branch.oid" if value != "(initial)" => st.head = Some(value.to_string()),
        "branch.head" if value != "(detached)" => st.branch = Some(value.to_string()),
        "branch.upstream" => st.upstream = Some(value.to_string()),
        "branch.ab" => {
            for part in value.split(' ') {
                if let Some(n) = part.strip_prefix('+') {
                    st.ahead = n.parse().unwrap_or(0);
                } else if let Some(n) = part.strip_prefix('-') {
                    st.behind = n.parse().unwrap_or(0);
                }
            }
        }
        "stash" => st.stash = value.parse().unwrap_or(0),
        _ => {}
    }
}

fn change(xy: &str, sub: &str, path: &str, orig: Option<String>) -> GitChange {
    let b = xy.as_bytes();
    GitChange {
        path: path.to_string(),
        orig_path: orig,
        index: GitFileState::from_code(b.first().copied().unwrap_or(b'.')),
        worktree: GitFileState::from_code(b.get(1).copied().unwrap_or(b'.')),
        conflict: false,
        submodule: sub.starts_with('S'),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_branch_headers_and_entries() {
        let raw = b"# branch.oid 1234abcd\0# branch.head main\0# branch.upstream origin/main\0# branch.ab +2 -1\0# stash 3\0\
1 .M N... 100644 100644 100644 aaa bbb src/a b.rs\0\
1 A. N... 000000 100644 100644 000 ccc new.txt\0\
2 R. N... 100644 100644 100644 ddd ddd R100 to.txt\0from.txt\0\
u UU N... 100644 100644 100644 100644 e1 e2 e3 both.txt\0\
? untracked dir/x.txt\0";
        let st = parse_status(raw, 100);
        assert_eq!(st.head.as_deref(), Some("1234abcd"));
        assert_eq!(st.branch.as_deref(), Some("main"));
        assert_eq!(st.upstream.as_deref(), Some("origin/main"));
        assert_eq!((st.ahead, st.behind, st.stash), (2, 1, 3));
        assert_eq!(st.changes.len(), 5);
        assert_eq!(st.changes[0].path, "src/a b.rs");
        assert_eq!(st.changes[0].index, GitFileState::Unmodified);
        assert_eq!(st.changes[0].worktree, GitFileState::Modified);
        assert_eq!(st.changes[1].index, GitFileState::Added);
        assert_eq!(st.changes[2].path, "to.txt");
        assert_eq!(st.changes[2].orig_path.as_deref(), Some("from.txt"));
        assert_eq!(st.changes[2].index, GitFileState::Renamed);
        assert!(st.changes[3].conflict);
        assert_eq!(st.changes[4].path, "untracked dir/x.txt");
        assert_eq!(st.changes[4].index, GitFileState::Untracked);
        assert!(!st.truncated);
    }

    #[test]
    fn initial_and_detached_and_limit() {
        let raw = b"# branch.oid (initial)\0# branch.head (detached)\0? a\0? b\0? c\0";
        let st = parse_status(raw, 2);
        assert_eq!(st.head, None);
        assert_eq!(st.branch, None);
        assert_eq!(st.changes.len(), 2);
        assert!(st.truncated);
    }
}
