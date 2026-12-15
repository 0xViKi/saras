//! User settings: a JSON file the user edits in Saras itself.
//!
//! The file is only created when the user opens it (Preferences: Open
//! Settings). Missing keys take their defaults, so the file can hold just
//! the settings that differ. A file that doesn't parse leaves the previous
//! settings in place and reports the error.

use crate::ai::{self, ProviderSetting};
use crate::lsp_client::{check_command, ServerSetting};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ThemeChoice {
    #[default]
    Dark,
    Light,
    /// Follow the operating system's light or dark appearance.
    System,
}

/// When files are saved without Ctrl+S.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum AutoSave {
    #[default]
    Off,
    /// `autoSaveDelay` milliseconds after typing pauses.
    AfterDelay,
    /// When the window loses focus or another tab is chosen.
    OnFocusChange,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    /// Save files on disk without Ctrl+S: "off", "afterDelay" or
    /// "onFocusChange". Untitled tabs are never auto saved.
    pub auto_save: AutoSave,
    /// Milliseconds for "afterDelay" (100 to 60000).
    pub auto_save_delay: u64,
    pub theme: ThemeChoice,
    /// Editor font size in pixels (8 to 40).
    pub font_size: f32,
    /// Columns per indentation level (1 to 16).
    pub tab_size: usize,
    /// Indent with tab characters instead of spaces.
    pub hard_tabs: bool,
    pub soft_wrap: bool,
    pub show_whitespace: bool,
    pub line_numbers: bool,
    /// Reopen the last folder and tabs on start.
    pub restore_session: bool,
    /// Quit without asking about unsaved changes, keeping them for the next
    /// start. Needs `restoreSession`.
    pub hot_exit: bool,
    /// Show hidden files in quick open and workspace search.
    pub include_hidden_files: bool,
    /// Stop a workspace search after this many matches (1 to 100000).
    pub search_max_results: usize,
    /// Shell for new terminals: empty for the system default, a shell id
    /// (`bash`, `zsh`, `pwsh`, ...) or an absolute path to a program.
    pub terminal_shell: String,
    /// Arguments for `terminalShell` when it is an absolute path.
    pub terminal_shell_args: Vec<String>,
    /// The git program: empty to find it on PATH, else an absolute path.
    pub git_path: String,
    /// Changes to the built-in language servers, and extra servers, by id:
    /// `{ "rust-analyzer": { "command": "/opt/ra" }, "pylsp": { "enabled":
    /// false }, "my-lsp": { "command": "mylsp", "languages": ["ruby"] } }`.
    pub lsp_servers: BTreeMap<String, ServerSetting>,
    /// Start a language server when a file of its language opens, instead
    /// of only on "Language Server: Start".
    pub lsp_auto_start: bool,
    /// Show the AI assistant. Off removes it from the window and the
    /// command palette. With no provider it sends nothing.
    pub ai_enabled: bool,
    /// AI providers by id. Keys are not here: "AI: Set API Key" keeps them
    /// in the system credential store.
    pub ai_providers: BTreeMap<String, ProviderSetting>,
    /// The provider id to use; empty for the first one.
    pub ai_provider: String,
    /// Extra instructions sent with every AI request.
    pub ai_instructions: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            auto_save: AutoSave::Off,
            auto_save_delay: 1000,
            theme: ThemeChoice::Dark,
            font_size: 14.0,
            tab_size: 4,
            hard_tabs: false,
            soft_wrap: false,
            show_whitespace: false,
            line_numbers: true,
            restore_session: true,
            hot_exit: true,
            include_hidden_files: false,
            search_max_results: 5000,
            terminal_shell: String::new(),
            terminal_shell_args: Vec::new(),
            git_path: String::new(),
            lsp_servers: BTreeMap::new(),
            lsp_auto_start: false,
            ai_enabled: true,
            ai_providers: BTreeMap::new(),
            ai_provider: String::new(),
            ai_instructions: String::new(),
        }
    }
}

impl Settings {
    /// Parse settings text. Out-of-range numbers are an error rather than
    /// silently clamped, so the user sees why a value didn't take effect.
    pub fn parse(text: &str) -> Result<Self, String> {
        let s: Settings = if text.trim().is_empty() {
            Settings::default()
        } else {
            serde_json::from_str(text).map_err(|e| e.to_string())?
        };
        if !(8.0..=40.0).contains(&s.font_size) {
            return Err(format!("fontSize must be 8 to 40, not {}", s.font_size));
        }
        if !(100..=60_000).contains(&s.auto_save_delay) {
            return Err(format!(
                "autoSaveDelay must be 100 to 60000, not {}",
                s.auto_save_delay
            ));
        }
        if !(1..=16).contains(&s.tab_size) {
            return Err(format!("tabSize must be 1 to 16, not {}", s.tab_size));
        }
        if !(1..=100_000).contains(&s.search_max_results) {
            return Err(format!(
                "searchMaxResults must be 1 to 100000, not {}",
                s.search_max_results
            ));
        }
        let shell = s.terminal_shell.trim();
        if (shell.contains('/') || shell.contains('\\')) && !Path::new(shell).is_absolute() {
            return Err(format!(
                "terminalShell must be a shell id or an absolute path, not {shell}"
            ));
        }
        if !s.git_path.is_empty() && !Path::new(&s.git_path).is_absolute() {
            return Err(format!(
                "gitPath must be empty or an absolute path, not {}",
                s.git_path
            ));
        }
        for (id, server) in &s.lsp_servers {
            if let Some(c) = &server.command {
                check_command(c).map_err(|e| format!("lspServers.{id}: {e}"))?;
            }
        }
        ai::validate(&s.ai_providers, &s.ai_provider)?;
        Ok(s)
    }

    /// Read `path`. A missing file gives the defaults.
    pub fn load(path: &Path) -> Result<Self, String> {
        match std::fs::read_to_string(path) {
            Ok(text) => Self::parse(&text).map_err(|e| format!("{}: {e}", path.display())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(e) => Err(format!("{}: {e}", path.display())),
        }
    }

    /// The text written when the user first opens the settings file: every
    /// setting with its default value.
    pub fn default_file_text() -> String {
        let mut text = serde_json::to_string_pretty(&Settings::default()).unwrap_or_default();
        text.push('\n');
        text
    }
}

/// Where Saras keeps its files. `SARAS_NATIVE_HOME` overrides the location
/// (used by tests and benchmarks so they don't touch the user's own data).
pub fn home_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("SARAS_NATIVE_HOME").filter(|d| !d.is_empty()) {
        return PathBuf::from(dir);
    }
    dirs::data_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("dev.saras.workstation")
        .join("native")
}

pub fn settings_path() -> PathBuf {
    home_dir().join("settings.json")
}

pub fn state_db_path() -> PathBuf {
    home_dir().join("state.db")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn partial_file_keeps_other_defaults() {
        let s = Settings::parse(r#"{ "tabSize": 2, "theme": "light" }"#).unwrap();
        assert_eq!(s.tab_size, 2);
        assert_eq!(s.theme, ThemeChoice::Light);
        assert_eq!(s.font_size, Settings::default().font_size);
        assert!(s.restore_session);
    }

    #[test]
    fn bad_values_are_reported() {
        assert!(Settings::parse(r#"{ "tabSize": 0 }"#).is_err());
        assert!(Settings::parse(r#"{ "fontSize": 100 }"#).is_err());
        assert!(Settings::parse(r#"{ "theme": "purple" }"#).is_err());
        // A misspelt key is an error, not silently ignored.
        assert!(Settings::parse(r#"{ "tabsize": 2 }"#).is_err());
        assert!(Settings::parse("{ not json").is_err());
        // Programs must be found on PATH or given by absolute path.
        assert!(Settings::parse(r#"{ "terminalShell": "./sh" }"#).is_err());
        assert!(Settings::parse(r#"{ "gitPath": "bin/git" }"#).is_err());
        assert!(Settings::parse(r#"{ "terminalShell": "zsh" }"#).is_ok());
        assert!(Settings::parse(r#"{ "lspServers": { "x": { "command": "a/b" } } }"#).is_err());
        assert!(Settings::parse(r#"{ "lspServers": { "x": { "cmd": "ab" } } }"#).is_err());
        assert!(Settings::parse(r#"{ "lspServers": { "x": { "command": "ab" } } }"#).is_ok());
        assert!(Settings::parse(r#"{ "aiProvider": "none" }"#).is_err());
        assert!(Settings::parse(
            r#"{ "aiProviders": { "o": { "kind": "ollama", "model": "m" } }, "aiProvider": "o" }"#
        )
        .is_ok());
    }

    #[test]
    fn default_file_round_trips_and_missing_file_is_default() {
        assert_eq!(
            Settings::parse(&Settings::default_file_text()).unwrap(),
            Settings::default()
        );
        let d = tempfile::tempdir().unwrap();
        assert_eq!(
            Settings::load(&d.path().join("none.json")).unwrap(),
            Settings::default()
        );
        assert_eq!(Settings::parse("  ").unwrap(), Settings::default());
    }
}
