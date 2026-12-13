//! A repository and the operations Saras runs on it.

use crate::cli::{self, failure, io_error, GitInfo, Output, LOCAL_TIMEOUT};
use crate::history::{
    parse_branches, parse_log, parse_name_status, GitBranch, GitCommit, GitCommitFile,
    BRANCH_FORMAT, LOG_FORMAT,
};
use crate::status::{parse_status, GitOperation, GitStatus};
use saras_core::{CoreError, CoreResult};
use serde::Serialize;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::Duration;
use ts_rs::TS;

/// Most changes listed by one status call.
pub const MAX_STATUS_ENTRIES: usize = 10_000;
/// Largest file shown from history or the index.
pub const MAX_BLOB_BYTES: u64 = 16 * 1024 * 1024;
/// Most commits returned by one history call.
pub const MAX_LOG: usize = 1_000;
/// Network commands get this long before they are stopped.
pub const NETWORK_TIMEOUT: Duration = Duration::from_secs(15 * 60);

#[derive(Debug, Clone)]
pub struct Repo {
    git: PathBuf,
    version: (u32, u32),
    root: PathBuf,
    git_dir: PathBuf,
}

/// File content at a revision or in the index.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitFileContent {
    /// The path does not exist at that revision.
    pub missing: bool,
    pub binary: bool,
    pub too_large: bool,
    #[ts(type = "number")]
    pub size: u64,
    /// UTF-8 text with CRLF normalised to LF and any BOM removed; None when
    /// missing, binary or too large.
    pub text: Option<String>,
    /// Bytes that are not valid UTF-8 were replaced.
    pub lossy: bool,
}

/// What a remote command printed.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitOutput {
    pub output: String,
}

fn version_tuple(v: &str) -> (u32, u32) {
    let mut it = v.split('.').map(|p| p.parse::<u32>().unwrap_or(0));
    (it.next().unwrap_or(0), it.next().unwrap_or(0))
}

/// A path inside the repository, as git expects it: relative, `/`-separated
/// and without `..`.
pub fn check_rel_path(p: &str) -> CoreResult<&str> {
    let path = Path::new(p);
    let ok = !p.is_empty()
        && !p.contains('\0')
        && path
            .components()
            .all(|c| matches!(c, Component::Normal(_) | Component::CurDir));
    if ok {
        Ok(p)
    } else {
        Err(CoreError::InvalidPath(format!(
            "{p} is not a path inside the repository"
        )))
    }
}

/// A revision Saras may ask for: "HEAD" or a commit id.
fn check_rev(rev: &str) -> CoreResult<&str> {
    let hex = (4..=64).contains(&rev.len()) && rev.bytes().all(|b| b.is_ascii_hexdigit());
    if rev == "HEAD" || hex {
        Ok(rev)
    } else {
        Err(CoreError::InvalidInput(format!("{rev} is not a commit id")))
    }
}

impl Repo {
    /// Find the repository containing `dir`. None if `dir` is not in a
    /// work tree (bare repositories are not supported).
    pub fn discover(git: &GitInfo, dir: &Path) -> CoreResult<Option<Repo>> {
        let program = PathBuf::from(&git.path);
        let out = cli::run_raw(
            &program,
            Some(dir),
            ["rev-parse", "--show-toplevel", "--absolute-git-dir"],
            None,
            None,
            LOCAL_TIMEOUT,
        )
        .map_err(io_error)?;
        if !out.ok() {
            if out.stderr.contains("dubious ownership") || out.stderr.contains("safe.directory") {
                return Err(CoreError::Tool(out.stderr.trim().to_string()));
            }
            return Ok(None);
        }
        let text = out.stdout_str();
        let mut lines = text.lines();
        let (Some(root), Some(git_dir)) = (lines.next(), lines.next()) else {
            return Ok(None);
        };
        Ok(Some(Repo {
            git: program,
            version: version_tuple(&git.version),
            root: dunce_like(root),
            git_dir: dunce_like(git_dir),
        }))
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn git_dir(&self) -> &Path {
        &self.git_dir
    }

    fn run(&self, args: &[&str], stdin: Option<&[u8]>) -> CoreResult<Output> {
        cli::run_raw(
            &self.git,
            Some(&self.root),
            args,
            stdin,
            None,
            LOCAL_TIMEOUT,
        )
        .map_err(io_error)
    }

    fn run_ok(&self, args: &[&str], stdin: Option<&[u8]>) -> CoreResult<Output> {
        let out = self.run(args, stdin)?;
        if out.ok() {
            Ok(out)
        } else {
            Err(failure(args, &out))
        }
    }

    /// Repository configuration (local and worktree scope) that makes git
    /// run programs or read other config files. Git commands are not run in
    /// such a repository until the user trusts it.
    pub fn risky_config(&self) -> CoreResult<Vec<String>> {
        let mut args = vec!["config", "--null", "--list"];
        let scoped = self.version >= (2, 26);
        if scoped {
            args.push("--show-scope");
        } else {
            args.push("--local");
        }
        let out = self.run(&args, None)?;
        if !out.ok() {
            // No config file at all is fine; anything else is reported.
            return if out.stderr.trim().is_empty() {
                Ok(Vec::new())
            } else {
                Err(failure(&args, &out))
            };
        }
        let text = out.stdout_str();
        let mut found = Vec::new();
        let mut items = text.split('\0').filter(|s| !s.is_empty());
        while let Some(first) = items.next() {
            // With --show-scope: "scope", "key\nvalue"; otherwise "key\nvalue".
            let (scope, entry) = if scoped {
                (first, items.next().unwrap_or(""))
            } else {
                ("local", first)
            };
            if scope != "local" && scope != "worktree" {
                continue;
            }
            let (key, value) = entry.split_once('\n').unwrap_or((entry, ""));
            if is_risky(key, value) && !found.iter().any(|k: &String| k == key) {
                found.push(key.to_string());
            }
        }
        Ok(found)
    }

    pub fn status(&self) -> CoreResult<GitStatus> {
        let mut args = vec![
            "status",
            "--porcelain=v2",
            "--branch",
            "-z",
            "--untracked-files=all",
        ];
        if self.version >= (2, 35) {
            args.push("--show-stash");
        }
        let out = self.run_ok(&args, None)?;
        let mut st = parse_status(&out.stdout, MAX_STATUS_ENTRIES);
        st.root = self.root.to_string_lossy().into_owned();
        st.operation = self.operation();
        Ok(st)
    }

    fn operation(&self) -> Option<GitOperation> {
        let d = &self.git_dir;
        if d.join("rebase-merge").exists() || d.join("rebase-apply").exists() {
            Some(GitOperation::Rebase)
        } else if d.join("MERGE_HEAD").exists() {
            Some(GitOperation::Merge)
        } else if d.join("CHERRY_PICK_HEAD").exists() {
            Some(GitOperation::CherryPick)
        } else if d.join("REVERT_HEAD").exists() {
            Some(GitOperation::Revert)
        } else if d.join("BISECT_LOG").exists() {
            Some(GitOperation::Bisect)
        } else {
            None
        }
    }

    /// A file as stored at `rev` ("HEAD" or a commit id), or in the index
    /// when `rev` is None.
    pub fn file_at(&self, rev: Option<&str>, path: &str) -> CoreResult<GitFileContent> {
        let path = check_rel_path(path)?.replace('\\', "/");
        let spec = match rev {
            Some(r) => format!("{}:{path}", check_rev(r)?),
            None => format!(":{path}"),
        };
        let missing = GitFileContent {
            missing: true,
            binary: false,
            too_large: false,
            size: 0,
            text: None,
            lossy: false,
        };
        let size_out = self.run(&["cat-file", "-s", &spec], None)?;
        if !size_out.ok() {
            return Ok(missing);
        }
        let size: u64 = size_out.stdout_str().trim().parse().unwrap_or(0);
        if size > MAX_BLOB_BYTES {
            return Ok(GitFileContent {
                missing: false,
                too_large: true,
                size,
                ..missing
            });
        }
        let out = self.run(&["cat-file", "blob", &spec], None)?;
        if !out.ok() {
            return Ok(missing);
        }
        let bytes = out.stdout;
        let probe = &bytes[..bytes.len().min(8000)];
        if probe.contains(&0) {
            return Ok(GitFileContent {
                missing: false,
                binary: true,
                size,
                ..missing
            });
        }
        let body = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&bytes);
        let (text, lossy) = match std::str::from_utf8(body) {
            Ok(s) => (s.to_string(), false),
            Err(_) => (String::from_utf8_lossy(body).into_owned(), true),
        };
        let text = if text.contains('\r') {
            text.replace("\r\n", "\n")
        } else {
            text
        };
        Ok(GitFileContent {
            missing: false,
            binary: false,
            too_large: false,
            size,
            text: Some(text),
            lossy,
        })
    }

    /// Blob ids of paths in the index (stage 0), as (path, id) pairs.
    /// Paths that are not in the index are left out.
    pub fn index_ids(&self, paths: &[String]) -> CoreResult<Vec<(String, String)>> {
        if paths.is_empty() {
            return Ok(Vec::new());
        }
        let args = self.with_paths(&["ls-files", "-s", "-z"], paths)?;
        let out = self.run_ok(&args, None)?;
        let mut ids = Vec::new();
        for rec in out.stdout.split(|b| *b == 0).filter(|r| !r.is_empty()) {
            let rec = String::from_utf8_lossy(rec);
            // "<mode> <id> <stage>\t<path>"
            let Some((meta, path)) = rec.split_once('\t') else {
                continue;
            };
            let mut f = meta.split(' ');
            let (_mode, id, stage) = (f.next(), f.next(), f.next());
            if let (Some(id), Some("0")) = (id, stage) {
                ids.push((path.to_string(), id.to_string()));
            }
        }
        Ok(ids)
    }

    fn with_paths<'a>(&self, base: &[&'a str], paths: &'a [String]) -> CoreResult<Vec<&'a str>> {
        let mut args = vec!["--literal-pathspecs"];
        args.extend_from_slice(base);
        args.push("--");
        for p in paths {
            args.push(check_rel_path(p)?);
        }
        Ok(args)
    }

    /// Stage paths (additions, edits and deletions); everything when empty.
    pub fn stage(&self, paths: &[String]) -> CoreResult<()> {
        if paths.is_empty() {
            self.run_ok(&["add", "-A"], None)?;
        } else {
            self.run_ok(&self.with_paths(&["add", "-A"], paths)?, None)?;
        }
        Ok(())
    }

    /// Unstage paths; everything when empty.
    pub fn unstage(&self, paths: &[String]) -> CoreResult<()> {
        let has_head = self
            .run(&["rev-parse", "--verify", "--quiet", "HEAD"], None)?
            .ok();
        let base: &[&str] = if has_head {
            &["reset", "-q", "HEAD"]
        } else {
            &["rm", "--cached", "-r", "-q"]
        };
        if paths.is_empty() {
            if has_head {
                self.run_ok(base, None)?;
            } else {
                self.run_ok(&["rm", "--cached", "-r", "-q", "--", "."], None)?;
            }
        } else {
            self.run_ok(&self.with_paths(base, paths)?, None)?;
        }
        Ok(())
    }

    /// Restore tracked files in the working tree to their staged state.
    /// Untracked files are not touched here.
    pub fn discard(&self, paths: &[String]) -> CoreResult<()> {
        if paths.is_empty() {
            return Ok(());
        }
        self.run_ok(&self.with_paths(&["checkout", "-q"], paths)?, None)?;
        Ok(())
    }

    /// Commit what is staged. Returns the new commit.
    pub fn commit(&self, message: &str, amend: bool, signoff: bool) -> CoreResult<GitCommit> {
        if message.trim().is_empty() && !amend {
            return Err(CoreError::InvalidInput(
                "the commit message is empty".into(),
            ));
        }
        let mut args = vec!["commit", "-q", "--cleanup=strip"];
        if amend {
            args.push("--amend");
        }
        if signoff {
            args.push("--signoff");
        }
        if message.trim().is_empty() {
            args.push("--no-edit");
        } else {
            args.extend(["-F", "-"]);
        }
        self.run_ok(&args, Some(message.as_bytes()))?;
        self.log(None, None, 0, 1)?
            .into_iter()
            .next()
            .ok_or_else(|| CoreError::Internal("the new commit was not found".into()))
    }

    /// The message of HEAD, for amending.
    pub fn head_message(&self) -> CoreResult<String> {
        Ok(self
            .run_ok(&["log", "-1", "--format=%B"], None)?
            .stdout_str()
            .trim_end()
            .to_string())
    }

    /// History of `rev` (HEAD by default), optionally limited to one path.
    pub fn log(
        &self,
        rev: Option<&str>,
        path: Option<&str>,
        skip: usize,
        limit: usize,
    ) -> CoreResult<Vec<GitCommit>> {
        let has_head = self
            .run(&["rev-parse", "--verify", "--quiet", "HEAD"], None)?
            .ok();
        if !has_head && rev.is_none() {
            return Ok(Vec::new());
        }
        let skip_arg = format!("--skip={skip}");
        let max_arg = format!("--max-count={}", limit.clamp(1, MAX_LOG));
        let mut args = vec![
            "--literal-pathspecs",
            "log",
            LOG_FORMAT,
            "--decorate=short",
            &skip_arg,
            &max_arg,
        ];
        let rev = match rev {
            Some(r) => check_rev(r)?,
            None => "HEAD",
        };
        args.push(rev);
        let checked;
        if let Some(p) = path {
            checked = check_rel_path(p)?.replace('\\', "/");
            args.extend(["--follow", "--", &checked]);
        }
        let out = self.run_ok(&args, None)?;
        Ok(parse_log(&out.stdout_str()))
    }

    /// Files changed by a commit, compared with its first parent.
    pub fn commit_files(&self, hash: &str) -> CoreResult<Vec<GitCommitFile>> {
        let hash = check_rev(hash)?;
        let parent = format!("{hash}^1");
        let has_parent = self
            .run(&["rev-parse", "--verify", "--quiet", &parent], None)?
            .ok();
        let out = if has_parent {
            self.run_ok(
                &[
                    "diff-tree",
                    "-r",
                    "-M",
                    "--name-status",
                    "-z",
                    &parent,
                    hash,
                ],
                None,
            )?
        } else {
            self.run_ok(
                &[
                    "diff-tree",
                    "-r",
                    "--root",
                    "--no-commit-id",
                    "-M",
                    "--name-status",
                    "-z",
                    hash,
                ],
                None,
            )?
        };
        Ok(parse_name_status(&out.stdout))
    }

    pub fn branches(&self) -> CoreResult<Vec<GitBranch>> {
        let out = self.run_ok(
            &["for-each-ref", BRANCH_FORMAT, "refs/heads", "refs/remotes"],
            None,
        )?;
        Ok(parse_branches(&out.stdout_str()))
    }

    pub fn remotes(&self) -> CoreResult<Vec<String>> {
        let out = self.run_ok(&["remote"], None)?;
        Ok(out
            .stdout_str()
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect())
    }

    fn check_branch_name(&self, name: &str) -> CoreResult<()> {
        if name.is_empty() || name.starts_with('-') {
            return Err(CoreError::InvalidInput(format!(
                "{name} is not a valid branch name"
            )));
        }
        let out = self.run(&["check-ref-format", "--branch", name], None)?;
        if out.ok() {
            Ok(())
        } else {
            Err(CoreError::InvalidInput(format!(
                "{name} is not a valid branch name"
            )))
        }
    }

    /// Check out a local branch, or a remote one as a new tracking branch
    /// (or its existing local namesake).
    pub fn checkout(&self, name: &str, remote: bool) -> CoreResult<()> {
        if remote {
            let remotes = self.remotes()?;
            let local = remotes
                .iter()
                .find_map(|r| {
                    name.strip_prefix(r.as_str())
                        .and_then(|rest| rest.strip_prefix('/'))
                })
                .ok_or_else(|| CoreError::InvalidInput(format!("{name} is not a remote branch")))?;
            self.check_branch_name(local)?;
            let exists = self
                .run(
                    &[
                        "rev-parse",
                        "--verify",
                        "--quiet",
                        &format!("refs/heads/{local}"),
                    ],
                    None,
                )?
                .ok();
            if exists {
                self.run_ok(&["checkout", "-q", local, "--"], None)?;
            } else {
                let remote_ref = format!("refs/remotes/{name}");
                self.run_ok(
                    &["checkout", "-q", "-b", local, "--track", &remote_ref, "--"],
                    None,
                )?;
            }
        } else {
            self.check_branch_name(name)?;
            self.run_ok(&["checkout", "-q", name, "--"], None)?;
        }
        Ok(())
    }

    /// Create a branch at HEAD and check it out.
    pub fn create_branch(&self, name: &str) -> CoreResult<()> {
        self.check_branch_name(name)?;
        self.run_ok(&["checkout", "-q", "-b", name, "--"], None)?;
        Ok(())
    }

    fn network(&self, args: &[&str], cancel: &AtomicBool) -> CoreResult<GitOutput> {
        let out = cli::run_raw(
            &self.git,
            Some(&self.root),
            args,
            None,
            Some(cancel),
            NETWORK_TIMEOUT,
        )
        .map_err(io_error)?;
        if !out.ok() {
            return Err(failure(args, &out));
        }
        let mut text = out.stdout_str();
        text.push_str(&out.stderr);
        Ok(GitOutput {
            output: text.trim().to_string(),
        })
    }

    pub fn fetch(&self, cancel: &AtomicBool) -> CoreResult<GitOutput> {
        self.network(&["fetch", "--all", "--prune"], cancel)
    }

    pub fn pull(&self, cancel: &AtomicBool) -> CoreResult<GitOutput> {
        self.network(&["pull"], cancel)
    }

    /// Push the current branch; with `set_upstream`, to `remote` under the
    /// same name, remembering it as the upstream.
    pub fn push(&self, set_upstream: Option<&str>, cancel: &AtomicBool) -> CoreResult<GitOutput> {
        match set_upstream {
            Some(remote) => {
                let remotes = self.remotes()?;
                if !remotes.iter().any(|r| r == remote) {
                    return Err(CoreError::InvalidInput(format!(
                        "there is no remote named {remote}"
                    )));
                }
                let branch = self
                    .run_ok(&["symbolic-ref", "--short", "HEAD"], None)?
                    .stdout_str();
                let branch = branch.trim();
                self.network(
                    &["push", "-u", remote, &format!("HEAD:refs/heads/{branch}")],
                    cancel,
                )
            }
            None => self.network(&["push"], cancel),
        }
    }
}

/// Git prints forward slashes on Windows; give paths the native form.
fn dunce_like(p: &str) -> PathBuf {
    if cfg!(windows) {
        PathBuf::from(p.replace('/', "\\"))
    } else {
        PathBuf::from(p)
    }
}

fn is_risky(key: &str, value: &str) -> bool {
    let k = key.to_ascii_lowercase();
    let last = k.rsplit('.').next().unwrap_or("");
    let section = k.split('.').next().unwrap_or("");
    let boolean = matches!(
        value.trim().to_ascii_lowercase().as_str(),
        "" | "true" | "false" | "yes" | "no" | "on" | "off" | "0" | "1"
    );
    match section {
        // A program path runs on every status; "true" is git's own daemon.
        "core" => match last {
            "fsmonitor" => !boolean,
            "hookspath"
            | "sshcommand"
            | "pager"
            | "editor"
            | "askpass"
            | "gitproxy"
            | "alternaterefscommand" => true,
            _ => false,
        },
        "filter" => matches!(last, "clean" | "smudge" | "process"),
        "diff" => last == "textconv" || last == "command" || k == "diff.external",
        "merge" => last == "driver",
        "include" | "includeif" => last == "path",
        "credential" => last == "helper",
        "sequence" => last == "editor",
        "gpg" => last == "program",
        "remote" => matches!(last, "uploadpack" | "receivepack" | "proxy"),
        "submodule" => last == "update" && value.trim_start().starts_with('!'),
        "uploadpack" => last == "packobjectshook",
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn risky_keys() {
        assert!(is_risky("core.fsmonitor", "/tmp/evil.sh"));
        assert!(!is_risky("core.fsmonitor", "true"));
        assert!(is_risky("filter.lfs.smudge", "git-lfs smudge -- %f"));
        assert!(is_risky("includeIf.gitdir:/x/.path", "other.cfg"));
        assert!(is_risky("core.hooksPath", ".githooks"));
        assert!(!is_risky("core.autocrlf", "true"));
        assert!(!is_risky("user.name", "x"));
        assert!(!is_risky("remote.origin.url", "https://example.com/r.git"));
    }

    #[test]
    fn validates_paths_and_revs() {
        assert!(check_rel_path("src/a.rs").is_ok());
        assert!(check_rel_path("../x").is_err());
        assert!(check_rel_path("/etc/passwd").is_err());
        assert!(check_rel_path("").is_err());
        assert!(check_rev("HEAD").is_ok());
        assert!(check_rev("deadbeef").is_ok());
        assert!(check_rev("--output=x").is_err());
        assert!(check_rev("main").is_err());
    }
}
