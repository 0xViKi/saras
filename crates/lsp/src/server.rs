//! Language server processes.
//!
//! A server starts only when the front-end asks for it (on an explicit user
//! action, or with the user's auto-start setting on). Each one gets a
//! reader thread that turns its stdout into messages, a thread that keeps
//! the tail of its stderr as a log, and a waiter that reports its exit.

use crate::framing::{read_message, write_message};
use saras_core::{CoreError, CoreResult};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{BufReader, BufWriter, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use ts_rs::TS;

/// Most servers running at once.
pub const MAX_SERVERS: usize = 16;
/// Bytes of stderr kept per server.
pub const LOG_LIMIT: usize = 256 * 1024;

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase", tag = "kind")]
#[ts(export)]
pub enum LspEvent {
    /// One JSON-RPC message from the server.
    Message { message: String },
    /// The server exited (or its output could not be read).
    Exit {
        code: Option<i32>,
        error: Option<String>,
    },
}

/// A program found for a server command.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ResolvedProgram {
    pub command: String,
    pub path: String,
}

struct Server {
    child: Arc<Mutex<Child>>,
    stdin: Mutex<BufWriter<ChildStdin>>,
    log: Arc<Mutex<String>>,
}

#[derive(Default)]
pub struct LspManager {
    servers: Mutex<(u32, HashMap<u32, Arc<Server>>)>,
}

impl LspManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// Start `program args…` in `cwd`. `on_event` receives its messages and
    /// finally its exit.
    pub fn spawn(
        &self,
        program: &Path,
        args: &[String],
        cwd: &Path,
        on_event: impl Fn(LspEvent) + Send + Sync + 'static,
    ) -> CoreResult<u32> {
        {
            let guard = self.servers.lock().unwrap_or_else(|e| e.into_inner());
            if guard.1.len() >= MAX_SERVERS {
                return Err(CoreError::InvalidInput(format!(
                    "at most {MAX_SERVERS} language servers can run at once"
                )));
            }
        }
        let mut cmd = command_for(program, args);
        cmd.current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        hide_console(&mut cmd);
        let mut child = cmd.spawn().map_err(|e| {
            CoreError::Unavailable(format!("could not start {}: {e}", program.display()))
        })?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| CoreError::Internal("no stdin".into()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| CoreError::Internal("no stdout".into()))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| CoreError::Internal("no stderr".into()))?;
        let log = Arc::new(Mutex::new(String::new()));
        let child = Arc::new(Mutex::new(child));
        let server = Arc::new(Server {
            child: child.clone(),
            stdin: Mutex::new(BufWriter::new(stdin)),
            log: log.clone(),
        });

        let id = {
            let mut guard = self.servers.lock().unwrap_or_else(|e| e.into_inner());
            guard.0 += 1;
            let id = guard.0;
            guard.1.insert(id, server);
            id
        };
        let name = program
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        tracing::info!(id, program = %program.display(), "language server started");

        // stderr -> log tail
        std::thread::Builder::new()
            .name(format!("lsp-{id}-stderr"))
            .spawn(move || {
                let mut src = stderr;
                let mut chunk = [0u8; 8192];
                while let Ok(n) = src.read(&mut chunk) {
                    if n == 0 {
                        break;
                    }
                    let text = String::from_utf8_lossy(&chunk[..n]);
                    let mut log = log.lock().unwrap_or_else(|e| e.into_inner());
                    log.push_str(&text);
                    if log.len() > LOG_LIMIT {
                        let mut cut = log.len() - LOG_LIMIT / 2;
                        while !log.is_char_boundary(cut) {
                            cut += 1;
                        }
                        log.drain(..cut);
                    }
                }
            })
            .map_err(|e| CoreError::Internal(e.to_string()))?;

        // stdout -> messages, then exit
        let on_event = Arc::new(on_event);
        std::thread::Builder::new()
            .name(format!("lsp-{id}-stdout"))
            .spawn(move || {
                let mut reader = BufReader::with_capacity(64 * 1024, stdout);
                let error = loop {
                    match read_message(&mut reader) {
                        Ok(Some(message)) => on_event(LspEvent::Message { message }),
                        Ok(None) => break None,
                        Err(e) => break Some(e.to_string()),
                    }
                };
                if error.is_some() {
                    // A server that speaks garbage is not useful; stop it.
                    let _ = child.lock().unwrap_or_else(|e| e.into_inner()).kill();
                }
                let code = wait_for_exit(&child);
                tracing::info!(id, name, ?code, ?error, "language server exited");
                on_event(LspEvent::Exit { code, error });
            })
            .map_err(|e| CoreError::Internal(e.to_string()))?;
        Ok(id)
    }

    fn get(&self, id: u32) -> CoreResult<Arc<Server>> {
        self.servers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .1
            .get(&id)
            .cloned()
            .ok_or_else(|| CoreError::InvalidInput(format!("language server {id} is not running")))
    }

    pub fn send(&self, id: u32, message: &str) -> CoreResult<()> {
        let server = self.get(id)?;
        let mut stdin = server.stdin.lock().unwrap_or_else(|e| e.into_inner());
        write_message(&mut *stdin, message).map_err(|e| {
            CoreError::Tool(format!("the language server is not accepting input: {e}"))
        })
    }

    pub fn log(&self, id: u32) -> CoreResult<String> {
        let server = self.get(id)?;
        let log = server.log.lock().unwrap_or_else(|e| e.into_inner()).clone();
        Ok(log)
    }

    /// Stop a server: give it `grace` to exit on its own (after the client
    /// sent shutdown/exit), then kill it.
    pub fn stop(&self, id: u32, grace: Duration) {
        let server = self
            .servers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .1
            .remove(&id);
        let Some(server) = server else { return };
        let child = server.child.clone();
        drop(server);
        std::thread::spawn(move || {
            let deadline = std::time::Instant::now() + grace;
            loop {
                let mut c = child.lock().unwrap_or_else(|e| e.into_inner());
                if matches!(c.try_wait(), Ok(Some(_))) {
                    return;
                }
                if std::time::Instant::now() >= deadline {
                    let _ = c.kill();
                    return;
                }
                drop(c);
                std::thread::sleep(Duration::from_millis(50));
            }
        });
    }

    pub fn running(&self) -> Vec<u32> {
        self.servers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .1
            .keys()
            .copied()
            .collect()
    }

    pub fn kill_all(&self) {
        let servers: Vec<_> = self
            .servers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .1
            .drain()
            .collect();
        for (_, s) in servers {
            let _ = s.child.lock().unwrap_or_else(|e| e.into_inner()).kill();
        }
    }
}

impl Drop for LspManager {
    fn drop(&mut self) {
        self.kill_all();
    }
}

fn wait_for_exit(child: &Arc<Mutex<Child>>) -> Option<i32> {
    loop {
        {
            let mut c = child.lock().unwrap_or_else(|e| e.into_inner());
            match c.try_wait() {
                Ok(Some(status)) => return status.code(),
                Ok(None) => {}
                Err(_) => return None,
            }
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// On Windows, `.cmd` and `.bat` shims (as npm installs) run through cmd.
fn command_for(program: &Path, args: &[String]) -> Command {
    let ext = program
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase());
    if cfg!(windows) && matches!(ext.as_deref(), Some("cmd" | "bat")) {
        let mut cmd = Command::new("cmd.exe");
        cmd.arg("/d").arg("/c").arg(program).args(args);
        cmd
    } else {
        let mut cmd = Command::new(program);
        cmd.args(args);
        cmd
    }
}

#[cfg(windows)]
fn hide_console(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x0800_0000);
}

#[cfg(not(windows))]
fn hide_console(_cmd: &mut Command) {}

/// Find a server program: an absolute path to an existing file, or a bare
/// name looked up on PATH (with PATHEXT on Windows).
pub fn resolve_program(command: &str) -> Option<PathBuf> {
    let command = command.trim();
    if command.is_empty() {
        return None;
    }
    let as_path = Path::new(command);
    if as_path.is_absolute() {
        return as_path.is_file().then(|| as_path.to_path_buf());
    }
    // Relative paths with separators would depend on the working folder,
    // which may be a project the user does not control.
    if command.contains('/') || command.contains('\\') {
        return None;
    }
    let exts: Vec<String> = if cfg!(windows) {
        let pathext = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into());
        let mut v: Vec<String> = pathext
            .split(';')
            .filter(|e| !e.is_empty())
            .map(|e| e.to_ascii_lowercase())
            .collect();
        v.insert(0, String::new());
        v
    } else {
        vec![String::new()]
    };
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        if !dir.is_absolute() {
            continue;
        }
        for ext in &exts {
            let candidate = dir.join(format!("{command}{ext}"));
            if is_executable(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

fn is_executable(p: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(p)
            .map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        p.is_file()
    }
}
