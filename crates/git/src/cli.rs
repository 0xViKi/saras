//! Locating the `git` executable and running it.
//!
//! Every call runs non-interactively: stdin is closed or fed by us,
//! terminal prompts are disabled and no pager runs. Commands can be
//! cancelled (the child is killed) and have a time limit.

use saras_core::{CoreError, CoreResult};
use serde::Serialize;
use std::ffi::OsStr;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use ts_rs::TS;

/// The git executable found on this machine.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitInfo {
    pub path: String,
    /// As printed by `git --version`, e.g. "2.43.0".
    pub version: String,
}

/// Largest output a single command may produce before it is stopped.
pub const MAX_OUTPUT: usize = 64 * 1024 * 1024;

/// Time limit for commands that only read local state.
pub const LOCAL_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug)]
pub struct Output {
    pub stdout: Vec<u8>,
    pub stderr: String,
    pub code: Option<i32>,
}

impl Output {
    pub fn ok(&self) -> bool {
        self.code == Some(0)
    }

    pub fn stdout_str(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }
}

/// Find git: an explicit path wins, then `PATH`, then (on Windows) the usual
/// install locations.
pub fn locate(custom: Option<&str>) -> CoreResult<GitInfo> {
    let program = match custom.map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) => {
            let path = PathBuf::from(p);
            if !path.is_absolute() || !path.is_file() {
                return Err(CoreError::Unavailable(format!(
                    "the Git executable {p} was not found; set git.path to the full path of git"
                )));
            }
            path
        }
        None => find_git().ok_or_else(|| {
            CoreError::Unavailable(
                "Git was not found. Install Git, or set git.path to the full path of the git executable."
                    .into(),
            )
        })?,
    };
    let out = run_raw(
        &program,
        None,
        ["--version"],
        None,
        None,
        Duration::from_secs(15),
    )
    .map_err(|e| CoreError::Unavailable(format!("could not run {}: {e}", program.display())))?;
    if !out.ok() {
        return Err(CoreError::Unavailable(format!(
            "{} --version failed: {}",
            program.display(),
            out.stderr.trim()
        )));
    }
    let text = out.stdout_str();
    let version = parse_version(&text).ok_or_else(|| {
        CoreError::Unavailable(format!(
            "unexpected output from git --version: {}",
            text.trim()
        ))
    })?;
    Ok(GitInfo {
        path: program.to_string_lossy().into_owned(),
        version,
    })
}

/// "git version 2.43.0.windows.1" -> "2.43.0.windows.1"
pub fn parse_version(text: &str) -> Option<String> {
    let rest = text.trim().strip_prefix("git version ")?;
    let v = rest.split_whitespace().next()?;
    v.chars().next()?.is_ascii_digit().then(|| v.to_string())
}

fn find_git() -> Option<PathBuf> {
    let names: &[&str] = if cfg!(windows) {
        &["git.exe"]
    } else {
        &["git"]
    };
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            for name in names {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    if cfg!(windows) {
        for var in [
            "ProgramFiles",
            "ProgramW6432",
            "ProgramFiles(x86)",
            "LOCALAPPDATA",
        ] {
            if let Some(base) = std::env::var_os(var) {
                let base = PathBuf::from(base);
                for sub in ["Git\\cmd\\git.exe", "Programs\\Git\\cmd\\git.exe"] {
                    let candidate = base.join(sub);
                    if candidate.is_file() {
                        return Some(candidate);
                    }
                }
            }
        }
    }
    None
}

/// Run `program args…` in `cwd`, feeding `stdin`, until it exits, the
/// cancel flag is set or `timeout` passes.
pub fn run_raw<I, S>(
    program: &Path,
    cwd: Option<&Path>,
    args: I,
    stdin: Option<&[u8]>,
    cancel: Option<&AtomicBool>,
    timeout: Duration,
) -> std::io::Result<Output>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(if stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        // Never wait for a password on a terminal nobody sees.
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_PAGER", "cat")
        .env("PAGER", "cat")
        // Background reads must not take locks the user's own git needs.
        .env("GIT_OPTIONAL_LOCKS", "0");
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    hide_console(&mut cmd);
    let mut child = cmd.spawn()?;
    if let Some(input) = stdin {
        if let Some(mut pipe) = child.stdin.take() {
            // A child that exits early closes the pipe; its exit code says why.
            let _ = pipe.write_all(input);
        }
    }
    let stdout = child.stdout.take().map(|s| reader(s, MAX_OUTPUT));
    let stderr = child.stderr.take().map(|s| reader(s, 1024 * 1024));
    let status = wait(&mut child, cancel, timeout);
    let out = stdout.and_then(|h| h.join().ok()).unwrap_or_default();
    let err = stderr.and_then(|h| h.join().ok()).unwrap_or_default();
    let status = status?;
    Ok(Output {
        stdout: out,
        stderr: String::from_utf8_lossy(&err).into_owned(),
        code: status,
    })
}

fn reader<R: Read + Send + 'static>(mut src: R, cap: usize) -> std::thread::JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 64 * 1024];
        loop {
            match src.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    // Keep draining past the cap so the child never blocks.
                    if buf.len() < cap {
                        let take = n.min(cap - buf.len());
                        buf.extend_from_slice(&chunk[..take]);
                    }
                }
            }
        }
        buf
    })
}

fn wait(
    child: &mut Child,
    cancel: Option<&AtomicBool>,
    timeout: Duration,
) -> std::io::Result<Option<i32>> {
    let start = Instant::now();
    let mut delay = Duration::from_millis(2);
    loop {
        if let Some(status) = child.try_wait()? {
            return Ok(status.code());
        }
        if cancel.is_some_and(|c| c.load(Ordering::Relaxed)) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(std::io::Error::new(
                std::io::ErrorKind::Interrupted,
                "cancelled",
            ));
        }
        if start.elapsed() > timeout {
            let _ = child.kill();
            let _ = child.wait();
            return Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                format!("git did not finish within {} s", timeout.as_secs()),
            ));
        }
        std::thread::sleep(delay);
        delay = (delay * 2).min(Duration::from_millis(50));
    }
}

#[cfg(windows)]
fn hide_console(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn hide_console(_cmd: &mut Command) {}

/// Turn a failed run into an error carrying git's own message.
pub fn failure(args: &[&str], out: &Output) -> CoreError {
    let msg = out.stderr.trim();
    let msg = if msg.is_empty() {
        out.stdout_str().trim().to_string()
    } else {
        msg.to_string()
    };
    let sub = args
        .iter()
        .find(|a| !a.starts_with('-'))
        .copied()
        .unwrap_or("git");
    if msg.is_empty() {
        CoreError::Tool(format!("git {sub} failed (exit code {:?})", out.code))
    } else {
        CoreError::Tool(msg)
    }
}

pub fn io_error(e: std::io::Error) -> CoreError {
    match e.kind() {
        std::io::ErrorKind::Interrupted => CoreError::Tool("cancelled".into()),
        std::io::ErrorKind::TimedOut => CoreError::Tool(e.to_string()),
        std::io::ErrorKind::NotFound => {
            CoreError::Unavailable("the Git executable is no longer available".into())
        }
        _ => CoreError::Internal(format!("could not run git: {e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_versions() {
        assert_eq!(
            parse_version("git version 2.43.0\n").as_deref(),
            Some("2.43.0")
        );
        assert_eq!(
            parse_version("git version 2.45.1.windows.1").as_deref(),
            Some("2.45.1.windows.1")
        );
        assert_eq!(parse_version("hello"), None);
    }
}
