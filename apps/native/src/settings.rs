//! User settings: a JSON file the user edits in Saras itself.
//!
//! The file is only created when the user opens it (Preferences: Open
//! Settings). Missing keys take their defaults, so the file can hold just
//! the settings that differ. A file that doesn't parse leaves the previous
//! settings in place and reports the error.

use serde::{Deserialize, Serialize};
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

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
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
}

impl Default for Settings {
    fn default() -> Self {
        Self {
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
        if !(1..=16).contains(&s.tab_size) {
            return Err(format!("tabSize must be 1 to 16, not {}", s.tab_size));
        }
        if !(1..=100_000).contains(&s.search_max_results) {
            return Err(format!(
                "searchMaxResults must be 1 to 100000, not {}",
                s.search_max_results
            ));
        }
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
