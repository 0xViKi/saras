use crate::utf8::Utf8Stream;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use saras_core::{CoreError, CoreResult};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;
use ts_rs::TS;

/// Sessions beyond this are refused, so a runaway caller cannot exhaust
/// process or PTY limits.
const MAX_SESSIONS: usize = 32;

pub struct SpawnOptions {
    pub program: String,
    pub args: Vec<String>,
    /// Working directory; the home directory if `None` or not a folder.
    pub cwd: Option<PathBuf>,
    pub env: Vec<(String, String)>,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TerminalExit {
    /// The shell's exit code, if it exited normally.
    pub code: Option<u32>,
}

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

type Sessions = Arc<Mutex<HashMap<u32, Session>>>;

/// Owns every running terminal. Dropping it kills them all.
#[derive(Default)]
pub struct TerminalManager {
    sessions: Sessions,
    next_id: AtomicU32,
}

fn pty_err(e: impl std::fmt::Display) -> CoreError {
    CoreError::Internal(format!("terminal: {e}"))
}

impl TerminalManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// Start a shell. `on_data` receives decoded output from a background
    /// thread; `on_exit` is called once, after the last output.
    pub fn spawn(
        &self,
        opts: SpawnOptions,
        mut on_data: impl FnMut(String) + Send + 'static,
        on_exit: impl FnOnce(TerminalExit) + Send + 'static,
    ) -> CoreResult<u32> {
        if self.sessions.lock().map(|s| s.len()).unwrap_or(0) >= MAX_SESSIONS {
            return Err(CoreError::InvalidInput(format!(
                "at most {MAX_SESSIONS} terminals can be open at once"
            )));
        }
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: opts.rows.max(2),
                cols: opts.cols.max(2),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(pty_err)?;

        let mut cmd = CommandBuilder::new(&opts.program);
        cmd.args(&opts.args);
        let cwd = opts
            .cwd
            .filter(|p| p.is_dir())
            .or_else(home_dir)
            .unwrap_or_else(|| PathBuf::from("."));
        cmd.cwd(cwd);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("TERM_PROGRAM", "Saras");
        for (k, v) in opts.env {
            cmd.env(k, v);
        }

        let mut child = pair.slave.spawn_command(cmd).map_err(|e| {
            CoreError::InvalidInput(format!("could not start {}: {e}", opts.program))
        })?;
        // The child holds its own handle to the slave side; dropping ours lets
        // the reader see end-of-file once the shell exits (on Unix).
        drop(pair.slave);

        let mut reader = pair.master.try_clone_reader().map_err(pty_err)?;
        let writer = pair.master.take_writer().map_err(pty_err)?;
        let killer = child.clone_killer();
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        self.sessions.lock().map_err(pty_err)?.insert(
            id,
            Session {
                master: pair.master,
                writer,
                killer,
            },
        );

        let (exit_tx, exit_rx) = mpsc::channel::<Option<u32>>();
        let sessions = self.sessions.clone();
        std::thread::Builder::new()
            .name(format!("terminal-{id}-wait"))
            .spawn(move || {
                let code = child.wait().ok().map(|s| s.exit_code());
                let _ = exit_tx.send(code);
                // Closing the PTY ends the reader on Windows, where ConPTY
                // keeps the output pipe open after the shell exits.
                std::thread::sleep(Duration::from_millis(150));
                if let Ok(mut s) = sessions.lock() {
                    s.remove(&id);
                }
            })
            .map_err(pty_err)?;

        std::thread::Builder::new()
            .name(format!("terminal-{id}-read"))
            .spawn(move || {
                let mut decoder = Utf8Stream::default();
                let mut buf = vec![0u8; 64 * 1024];
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            let text = decoder.push(&buf[..n]);
                            if !text.is_empty() {
                                on_data(text);
                            }
                        }
                    }
                }
                let tail = decoder.finish();
                if !tail.is_empty() {
                    on_data(tail);
                }
                let code = exit_rx.recv_timeout(Duration::from_secs(5)).ok().flatten();
                on_exit(TerminalExit { code });
            })
            .map_err(pty_err)?;
        Ok(id)
    }

    fn with_session<T>(
        &self,
        id: u32,
        f: impl FnOnce(&mut Session) -> CoreResult<T>,
    ) -> CoreResult<T> {
        let mut sessions = self.sessions.lock().map_err(pty_err)?;
        let session = sessions
            .get_mut(&id)
            .ok_or_else(|| CoreError::InvalidInput(format!("terminal {id} is not running")))?;
        f(session)
    }

    /// Send keyboard input or pasted text to the shell.
    pub fn write(&self, id: u32, data: &str) -> CoreResult<()> {
        self.with_session(id, |s| {
            s.writer.write_all(data.as_bytes()).map_err(pty_err)?;
            s.writer.flush().map_err(pty_err)
        })
    }

    pub fn resize(&self, id: u32, cols: u16, rows: u16) -> CoreResult<()> {
        self.with_session(id, |s| {
            s.master
                .resize(PtySize {
                    rows: rows.max(2),
                    cols: cols.max(2),
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .map_err(pty_err)
        })
    }

    /// Stop a shell and everything attached to its terminal.
    pub fn kill(&self, id: u32) -> CoreResult<()> {
        let session = self.sessions.lock().map_err(pty_err)?.remove(&id);
        if let Some(mut s) = session {
            let _ = s.killer.kill();
        }
        Ok(())
    }

    pub fn count(&self) -> usize {
        self.sessions.lock().map(|s| s.len()).unwrap_or(0)
    }

    pub fn kill_all(&self) {
        if let Ok(mut sessions) = self.sessions.lock() {
            for (_, mut s) in sessions.drain() {
                let _ = s.killer.kill();
            }
        }
    }
}

impl Drop for TerminalManager {
    fn drop(&mut self) {
        self.kill_all();
    }
}

fn home_dir() -> Option<PathBuf> {
    let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(var).map(PathBuf::from)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::sync::mpsc::Receiver;
    use std::time::Instant;

    fn start(
        m: &TerminalManager,
        program: &str,
        args: &[&str],
        cwd: Option<PathBuf>,
    ) -> (u32, Receiver<String>, Receiver<TerminalExit>) {
        let (dtx, drx) = mpsc::channel();
        let (etx, erx) = mpsc::channel();
        let id = m
            .spawn(
                SpawnOptions {
                    program: program.into(),
                    args: args.iter().map(|a| a.to_string()).collect(),
                    cwd,
                    env: vec![("SARAS_TEST".into(), "yes".into())],
                    cols: 80,
                    rows: 24,
                },
                move |d| {
                    let _ = dtx.send(d);
                },
                move |e| {
                    let _ = etx.send(e);
                },
            )
            .unwrap();
        (id, drx, erx)
    }

    fn read_until(rx: &Receiver<String>, needle: &str) -> String {
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut all = String::new();
        while Instant::now() < deadline {
            if let Ok(d) = rx.recv_timeout(Duration::from_millis(100)) {
                all.push_str(&d);
                if all.contains(needle) {
                    return all;
                }
            }
        }
        panic!("did not see {needle:?} in {all:?}");
    }

    #[test]
    fn runs_a_shell_with_cwd_env_and_exit_code() {
        let m = TerminalManager::new();
        let dir = tempfile::tempdir().unwrap();
        let (id, data, exit) = start(&m, "/bin/sh", &[], Some(dir.path().to_path_buf()));
        m.write(id, "echo \"[$SARAS_TEST:$TERM]\"; pwd; exit 3\n")
            .unwrap();
        let real = std::fs::canonicalize(dir.path()).unwrap();
        let out = read_until(&data, &format!("{}\r\n", real.display()));
        assert!(out.contains("[yes:xterm-256color]"));
        let e = exit.recv_timeout(Duration::from_secs(10)).unwrap();
        assert_eq!(e.code, Some(3));
        let deadline = Instant::now() + Duration::from_secs(2);
        while m.count() > 0 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(m.count(), 0);
    }

    #[test]
    fn resize_is_seen_by_the_shell() {
        let m = TerminalManager::new();
        let (id, data, _exit) = start(&m, "/bin/sh", &[], None);
        m.resize(id, 123, 45).unwrap();
        m.write(id, "stty size\n").unwrap();
        read_until(&data, "45 123");
        m.kill(id).unwrap();
        assert!(m.write(id, "x").is_err());
    }

    #[test]
    fn kill_ends_a_running_program() {
        let m = TerminalManager::new();
        let (id, _data, exit) = start(&m, "/bin/sh", &["-c", "sleep 30"], None);
        m.kill(id).unwrap();
        exit.recv_timeout(Duration::from_secs(10)).unwrap();
    }

    #[test]
    fn missing_program_is_an_error() {
        let m = TerminalManager::new();
        let r = m.spawn(
            SpawnOptions {
                program: "/nonexistent/shell".into(),
                args: vec![],
                cwd: None,
                env: vec![],
                cols: 80,
                rows: 24,
            },
            |_| {},
            |_| {},
        );
        assert!(r.is_err());
    }
}
