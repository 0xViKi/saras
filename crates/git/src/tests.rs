//! Tests against real repositories in temporary folders. They are skipped
//! when git is not installed.

use super::*;
use std::fs;
use std::path::Path;
use std::sync::atomic::AtomicBool;

fn git() -> Option<GitInfo> {
    locate(None).ok()
}

fn sh(dir: &Path, args: &[&str]) {
    let st = std::process::Command::new("git")
        .args(args)
        .current_dir(dir)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .status()
        .unwrap();
    assert!(st.success(), "git {args:?} failed");
}

fn init(dir: &Path) {
    sh(dir, &["init", "-q", "-b", "main"]);
    sh(dir, &["config", "user.name", "Tester"]);
    sh(dir, &["config", "user.email", "tester@example.com"]);
    sh(dir, &["config", "commit.gpgsign", "false"]);
}

#[test]
fn full_workflow() {
    let Some(g) = git() else { return };
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    assert!(Repo::discover(&g, dir).unwrap().is_none());
    init(dir);
    fs::create_dir(dir.join("sub")).unwrap();
    let repo = Repo::discover(&g, &dir.join("sub")).unwrap().expect("repo");
    assert_eq!(
        repo.root().canonicalize().unwrap(),
        dir.canonicalize().unwrap()
    );
    assert!(repo.risky_config().unwrap().is_empty());

    // Empty repository.
    let st = repo.status().unwrap();
    assert_eq!(st.branch.as_deref(), Some("main"));
    assert_eq!(st.head, None);
    assert!(repo.log(None, None, 0, 10).unwrap().is_empty());

    fs::write(dir.join("a.txt"), "one\r\ntwo\r\n").unwrap();
    fs::write(dir.join("sub/b.txt"), "bee\n").unwrap();
    let st = repo.status().unwrap();
    assert_eq!(st.changes.len(), 2);
    assert!(st
        .changes
        .iter()
        .all(|c| c.index == GitFileState::Untracked));

    repo.stage(&["a.txt".into()]).unwrap();
    // Unstage before the first commit uses `rm --cached`.
    repo.unstage(&["a.txt".into()]).unwrap();
    repo.stage(&[]).unwrap();
    let st = repo.status().unwrap();
    assert!(st.changes.iter().all(|c| c.index == GitFileState::Added));
    let index = repo.file_at(None, "a.txt").unwrap();
    assert_eq!(index.text.as_deref(), Some("one\ntwo\n"));

    let ids = repo
        .index_ids(&["a.txt".into(), "sub/b.txt".into(), "nope.txt".into()])
        .unwrap();
    assert_eq!(ids.len(), 2);
    assert_eq!(ids[0].0, "a.txt");
    assert!(ids[0].1.len() >= 40);

    let c1 = repo.commit("First commit\n\nBody", false, false).unwrap();
    assert_eq!(c1.subject, "First commit");
    assert!(c1.parents.is_empty());
    assert_eq!(repo.commit_files(&c1.hash).unwrap().len(), 2);
    assert!(repo.status().unwrap().changes.is_empty());
    assert_eq!(repo.head_message().unwrap(), "First commit\n\nBody");

    // Edit, rename, delete.
    fs::write(dir.join("a.txt"), "one\nTWO\n").unwrap();
    sh(dir, &["mv", "sub/b.txt", "sub/c.txt"]);
    let st = repo.status().unwrap();
    let renamed = st.changes.iter().find(|c| c.path == "sub/c.txt").unwrap();
    assert_eq!(renamed.orig_path.as_deref(), Some("sub/b.txt"));
    assert_eq!(renamed.index, GitFileState::Renamed);
    let edited = st.changes.iter().find(|c| c.path == "a.txt").unwrap();
    assert_eq!(edited.worktree, GitFileState::Modified);

    // Discard restores the staged content.
    repo.discard(&["a.txt".into()]).unwrap();
    assert_eq!(
        fs::read_to_string(dir.join("a.txt")).unwrap(),
        "one\r\ntwo\r\n"
    );

    let c2 = repo.commit("Rename b", false, false).unwrap();
    assert_eq!(c2.parents, vec![c1.hash.clone()]);
    let files = repo.commit_files(&c2.hash).unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].state, GitFileState::Renamed);
    assert_eq!(
        repo.file_at(Some(&c1.hash), "sub/b.txt")
            .unwrap()
            .text
            .as_deref(),
        Some("bee\n")
    );
    assert!(repo.file_at(Some("HEAD"), "sub/b.txt").unwrap().missing);

    // Amend keeps one commit.
    let c3 = repo.commit("Rename b to c", true, false).unwrap();
    assert_eq!(repo.log(None, None, 0, 10).unwrap().len(), 2);
    assert_eq!(c3.subject, "Rename b to c");
    let hist = repo.log(None, Some("sub/c.txt"), 0, 10).unwrap();
    assert_eq!(hist.len(), 2, "--follow tracks the rename");

    // Branches.
    repo.create_branch("feature/x").unwrap();
    let st = repo.status().unwrap();
    assert_eq!(st.branch.as_deref(), Some("feature/x"));
    let branches = repo.branches().unwrap();
    assert!(branches.iter().any(|b| b.name == "main" && !b.remote));
    assert!(branches.iter().any(|b| b.name == "feature/x" && b.current));
    repo.checkout("main", false).unwrap();
    assert_eq!(repo.status().unwrap().branch.as_deref(), Some("main"));
    assert!(repo.create_branch("-evil").is_err());
    assert!(repo.create_branch("bad..name").is_err());

    // Binary and missing files.
    fs::write(dir.join("bin.dat"), [0u8, 1, 2, 3]).unwrap();
    repo.stage(&["bin.dat".into()]).unwrap();
    assert!(repo.file_at(None, "bin.dat").unwrap().binary);
    assert!(repo.file_at(None, "nope.txt").unwrap().missing);
    assert!(repo.file_at(None, "../x").is_err());

    // Pathspec magic is taken literally.
    fs::write(dir.join(":(glob)*"), "x").ok();
    if dir.join(":(glob)*").exists() {
        repo.stage(&[":(glob)*".into()]).unwrap();
        let st = repo.status().unwrap();
        assert!(st
            .changes
            .iter()
            .any(|c| c.path == ":(glob)*" && c.index == GitFileState::Added));
        assert!(st
            .changes
            .iter()
            .all(|c| c.path == ":(glob)*" || c.path == "bin.dat"));
    }

    assert!(repo.commit("   ", false, false).is_err());
}

#[test]
fn flags_risky_repository_config() {
    let Some(g) = git() else { return };
    let tmp = tempfile::tempdir().unwrap();
    init(tmp.path());
    sh(tmp.path(), &["config", "core.fsmonitor", "/tmp/not-run.sh"]);
    sh(tmp.path(), &["config", "filter.x.clean", "cat"]);
    let repo = Repo::discover(&g, tmp.path()).unwrap().unwrap();
    let risky = repo.risky_config().unwrap();
    assert!(risky.contains(&"core.fsmonitor".to_string()), "{risky:?}");
    assert!(risky.contains(&"filter.x.clean".to_string()), "{risky:?}");
}

#[test]
fn push_and_pull_with_a_local_remote() {
    let Some(g) = git() else { return };
    let tmp = tempfile::tempdir().unwrap();
    let remote = tmp.path().join("remote.git");
    let work = tmp.path().join("work");
    let other = tmp.path().join("other");
    fs::create_dir_all(&work).unwrap();
    sh(
        tmp.path(),
        &[
            "init",
            "-q",
            "--bare",
            "-b",
            "main",
            remote.to_str().unwrap(),
        ],
    );
    init(&work);
    sh(
        &work,
        &["remote", "add", "origin", remote.to_str().unwrap()],
    );
    fs::write(work.join("f.txt"), "1\n").unwrap();
    let repo = Repo::discover(&g, &work).unwrap().unwrap();
    repo.stage(&[]).unwrap();
    repo.commit("one", false, false).unwrap();
    let cancel = AtomicBool::new(false);
    assert!(repo.push(Some("nope"), &cancel).is_err());
    repo.push(Some("origin"), &cancel).unwrap();
    let st = repo.status().unwrap();
    assert_eq!(st.upstream.as_deref(), Some("origin/main"));
    assert_eq!((st.ahead, st.behind), (0, 0));

    sh(
        tmp.path(),
        &[
            "clone",
            "-q",
            remote.to_str().unwrap(),
            other.to_str().unwrap(),
        ],
    );
    sh(&other, &["config", "user.name", "Other"]);
    sh(&other, &["config", "user.email", "o@example.com"]);
    fs::write(other.join("f.txt"), "2\n").unwrap();
    sh(&other, &["commit", "-q", "-am", "two"]);
    sh(&other, &["push", "-q"]);

    repo.fetch(&cancel).unwrap();
    assert_eq!(repo.status().unwrap().behind, 1);
    sh(&work, &["config", "pull.rebase", "false"]);
    repo.pull(&cancel).unwrap();
    assert_eq!(fs::read_to_string(work.join("f.txt")).unwrap(), "2\n");

    // A remote branch checks out as a new tracking branch.
    sh(&other, &["checkout", "-q", "-b", "topic"]);
    sh(&other, &["push", "-q", "-u", "origin", "topic"]);
    repo.fetch(&cancel).unwrap();
    assert!(repo
        .branches()
        .unwrap()
        .iter()
        .any(|b| b.name == "origin/topic" && b.remote));
    repo.checkout("origin/topic", true).unwrap();
    let st = repo.status().unwrap();
    assert_eq!(st.branch.as_deref(), Some("topic"));
    assert_eq!(st.upstream.as_deref(), Some("origin/topic"));
    assert!(repo.checkout("nowhere/topic", true).is_err());

    let cancelled = AtomicBool::new(true);
    assert!(repo.fetch(&cancelled).is_err());
}
