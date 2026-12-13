use serde::Serialize;
use std::path::{Path, PathBuf};
use ts_rs::TS;

/// A shell the terminal can start.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ShellProfile {
    /// Stable id, used in settings (`bash`, `zsh`, `pwsh`, `cmd`, ...).
    pub id: String,
    pub name: String,
    pub path: String,
    pub args: Vec<String>,
    /// The shell to use when the user has not chosen one.
    pub is_default: bool,
}

/// Shells found on this machine, default first.
pub fn detect_shells() -> Vec<ShellProfile> {
    let mut shells = if cfg!(windows) {
        windows_shells()
    } else {
        unix_shells(
            &std::fs::read_to_string("/etc/shells").unwrap_or_default(),
            std::env::var("SHELL").ok().as_deref(),
        )
    };
    shells.sort_by_key(|s| !s.is_default);
    shells
}

/// Shells listed in /etc/shells that exist, one per name; `$SHELL` is the
/// default.
fn unix_shells(etc_shells: &str, login_shell: Option<&str>) -> Vec<ShellProfile> {
    const SKIP: &[&str] = &["nologin", "false", "git-shell", "rbash", "tmux", "screen"];
    let mut candidates: Vec<String> = etc_shells
        .lines()
        .map(str::trim)
        .filter(|l| l.starts_with('/'))
        .map(String::from)
        .collect();
    if let Some(sh) = login_shell {
        candidates.insert(0, sh.to_string());
    }
    for fallback in ["/bin/bash", "/bin/sh"] {
        candidates.push(fallback.into());
    }
    let mut out: Vec<ShellProfile> = Vec::new();
    for path in candidates {
        let p = Path::new(&path);
        let Some(id) = p.file_name().and_then(|n| n.to_str()).map(String::from) else {
            continue;
        };
        if SKIP.contains(&id.as_str()) || out.iter().any(|s| s.id == id) || !is_executable(p) {
            continue;
        }
        let is_default = out.is_empty() && login_shell.is_some_and(|l| Path::new(l) == p);
        out.push(ShellProfile {
            name: display_name(&id),
            id,
            path,
            args: Vec::new(),
            is_default,
        });
    }
    if !out.iter().any(|s| s.is_default) {
        if let Some(first) = out.first_mut() {
            first.is_default = true;
        }
    }
    out
}

fn display_name(id: &str) -> String {
    match id {
        "bash" => "Bash".into(),
        "zsh" => "Zsh".into(),
        "fish" => "Fish".into(),
        "sh" => "sh".into(),
        "dash" => "Dash".into(),
        "ksh" => "KornShell".into(),
        "tcsh" => "tcsh".into(),
        "nu" => "Nushell".into(),
        "pwsh" => "PowerShell".into(),
        other => other.to_string(),
    }
}

fn windows_shells() -> Vec<ShellProfile> {
    let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let system32 = PathBuf::from(&system_root).join("System32");
    let mut out = Vec::new();
    let mut add = |id: &str, name: &str, path: PathBuf, args: &[&str]| {
        if path.is_file() {
            out.push(ShellProfile {
                id: id.into(),
                name: name.into(),
                path: path.to_string_lossy().into_owned(),
                args: args.iter().map(|a| a.to_string()).collect(),
                is_default: false,
            });
        }
    };
    if let Some(pwsh) = find_in_path("pwsh.exe") {
        add("pwsh", "PowerShell", pwsh, &["-NoLogo"]);
    }
    add(
        "powershell",
        "Windows PowerShell",
        system32.join(r"WindowsPowerShell\v1.0\powershell.exe"),
        &["-NoLogo"],
    );
    let cmd = std::env::var("ComSpec")
        .map(PathBuf::from)
        .unwrap_or_else(|_| system32.join("cmd.exe"));
    add("cmd", "Command Prompt", cmd, &[]);
    for base in ["ProgramFiles", "ProgramW6432"] {
        if let Ok(dir) = std::env::var(base) {
            let bash = PathBuf::from(dir).join(r"Git\bin\bash.exe");
            if bash.is_file() {
                add("git-bash", "Git Bash", bash, &["--login", "-i"]);
                break;
            }
        }
    }
    add("wsl", "WSL", system32.join("wsl.exe"), &[]);
    if let Some(first) = out.first_mut() {
        first.is_default = true;
    }
    out
}

/// Find an executable on `PATH`.
pub fn find_in_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|dir| dir.join(name))
        .find(|p| is_executable(p))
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

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn login_shell_is_default_and_duplicates_are_dropped() {
        let shells = unix_shells(
            "# comment\n/bin/sh\n/bin/bash\n/usr/bin/bash\n/usr/sbin/nologin\n/bin/doesnotexist\n",
            Some("/bin/bash"),
        );
        assert_eq!(shells[0].id, "bash");
        assert!(shells[0].is_default);
        assert_eq!(shells.iter().filter(|s| s.id == "bash").count(), 1);
        assert!(shells
            .iter()
            .all(|s| s.id != "nologin" && s.id != "doesnotexist"));
        assert!(shells.iter().any(|s| s.id == "sh"));
    }

    #[test]
    fn falls_back_without_login_shell() {
        let shells = unix_shells("", None);
        assert!(shells.first().is_some_and(|s| s.is_default));
    }
}
