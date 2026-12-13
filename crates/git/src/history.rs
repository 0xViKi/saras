//! Commits, branches and changed-file lists.

use crate::status::GitFileState;
use serde::Serialize;
use ts_rs::TS;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitCommit {
    pub hash: String,
    pub short_hash: String,
    pub author: String,
    pub email: String,
    /// Author time, seconds since the Unix epoch.
    #[ts(type = "number")]
    pub time: i64,
    pub parents: Vec<String>,
    /// Branch and tag names pointing here, as `git log --decorate` shows them.
    pub refs: Vec<String>,
    pub subject: String,
}

/// `--format` for [`parse_log`]: fields separated by 0x1f, records by 0x1e.
pub const LOG_FORMAT: &str = "--format=%H%x1f%h%x1f%an%x1f%ae%x1f%at%x1f%P%x1f%D%x1f%s%x1e";

pub fn parse_log(out: &str) -> Vec<GitCommit> {
    out.split('\x1e')
        .map(|r| r.trim_start_matches(['\n', '\r']))
        .filter(|r| !r.is_empty())
        .filter_map(|r| {
            let f: Vec<&str> = r.splitn(8, '\x1f').collect();
            if f.len() < 8 {
                return None;
            }
            Some(GitCommit {
                hash: f[0].to_string(),
                short_hash: f[1].to_string(),
                author: f[2].to_string(),
                email: f[3].to_string(),
                time: f[4].parse().unwrap_or(0),
                parents: f[5].split_whitespace().map(str::to_string).collect(),
                refs: f[6]
                    .split(", ")
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .collect(),
                subject: f[7].trim_end().to_string(),
            })
        })
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitBranch {
    /// Short name: "main" or "origin/main".
    pub name: String,
    /// Full ref: "refs/heads/main".
    pub full_ref: String,
    pub remote: bool,
    pub current: bool,
    pub upstream: Option<String>,
    pub hash: String,
    #[ts(type = "number")]
    pub time: i64,
    pub subject: String,
}

pub const BRANCH_FORMAT: &str = "--format=%(refname)%1f%(refname:short)%1f%(objectname:short)%1f%(upstream:short)%1f%(HEAD)%1f%(committerdate:unix)%1f%(contents:subject)";

pub fn parse_branches(out: &str) -> Vec<GitBranch> {
    out.lines()
        .filter_map(|line| {
            let f: Vec<&str> = line.splitn(7, '\x1f').collect();
            if f.len() < 7 {
                return None;
            }
            let full = f[0];
            // "origin/HEAD" is an alias, not a branch.
            if full.starts_with("refs/remotes/") && full.ends_with("/HEAD") {
                return None;
            }
            Some(GitBranch {
                name: f[1].to_string(),
                full_ref: full.to_string(),
                remote: full.starts_with("refs/remotes/"),
                current: f[4] == "*",
                upstream: Some(f[3]).filter(|s| !s.is_empty()).map(str::to_string),
                hash: f[2].to_string(),
                time: f[5].parse().unwrap_or(0),
                subject: f[6].to_string(),
            })
        })
        .collect()
}

/// A file changed by a commit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitCommitFile {
    pub path: String,
    pub orig_path: Option<String>,
    pub state: GitFileState,
}

/// Parse `--name-status -z` output.
pub fn parse_name_status(out: &[u8]) -> Vec<GitCommitFile> {
    let mut items = out
        .split(|b| *b == 0)
        .map(|s| String::from_utf8_lossy(s).into_owned());
    let mut files = Vec::new();
    while let Some(code) = items.next() {
        let code = code.trim().to_string();
        let Some(letter) = code.bytes().next() else {
            continue;
        };
        let state = match letter {
            b'A' => GitFileState::Added,
            b'D' => GitFileState::Deleted,
            b'R' => GitFileState::Renamed,
            b'C' => GitFileState::Copied,
            b'T' => GitFileState::TypeChanged,
            b'U' => GitFileState::Unmerged,
            _ => GitFileState::Modified,
        };
        if matches!(letter, b'R' | b'C') {
            let (Some(from), Some(to)) = (items.next(), items.next()) else {
                break;
            };
            files.push(GitCommitFile {
                path: to,
                orig_path: Some(from),
                state,
            });
        } else {
            let Some(path) = items.next() else { break };
            files.push(GitCommitFile {
                path,
                orig_path: None,
                state,
            });
        }
    }
    files
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_log_records() {
        let raw = "aaa\x1fa\x1fAda\x1fada@example.com\x1f1700000000\x1fp1 p2\x1fHEAD -> main, tag: v1\x1fMerge things\x1e\n\
bbb\x1fb\x1fBo\x1fbo@example.com\x1f1600000000\x1f\x1f\x1fFirst: with \x1f odd\x1e\n";
        let log = parse_log(raw);
        assert_eq!(log.len(), 2);
        assert_eq!(log[0].parents, vec!["p1", "p2"]);
        assert_eq!(log[0].refs, vec!["HEAD -> main", "tag: v1"]);
        assert!(log[1].parents.is_empty());
        assert!(log[1].refs.is_empty());
        assert_eq!(log[1].subject, "First: with \x1f odd");
        assert_eq!(log[1].time, 1_600_000_000);
    }

    #[test]
    fn parses_branches_and_skips_remote_head() {
        let raw = "refs/heads/main\x1fmain\x1fabc\x1forigin/main\x1f*\x1f10\x1fsubj\n\
refs/remotes/origin/HEAD\x1forigin\x1fabc\x1f\x1f \x1f10\x1fsubj\n\
refs/remotes/origin/dev\x1forigin/dev\x1fdef\x1f\x1f \x1f11\x1fother\n";
        let b = parse_branches(raw);
        assert_eq!(b.len(), 2);
        assert!(b[0].current && !b[0].remote);
        assert_eq!(b[0].upstream.as_deref(), Some("origin/main"));
        assert!(b[1].remote && !b[1].current);
    }

    #[test]
    fn parses_name_status() {
        let raw = b"M\0a.txt\0R087\0old.txt\0new.txt\0D\0gone.txt\0";
        let f = parse_name_status(raw);
        assert_eq!(f.len(), 3);
        assert_eq!(f[1].path, "new.txt");
        assert_eq!(f[1].orig_path.as_deref(), Some("old.txt"));
        assert_eq!(f[2].state, GitFileState::Deleted);
    }
}
