//! The command palette (Ctrl+Shift+P) and quick open (Ctrl+P), drawn over
//! the workbench with gpui-kit's `Command` list.
//!
//! Quick open matches files in the open folder (from `saras-workspace`,
//! honouring .gitignore), plus open and recent files. A query starting with
//! `:` goes to a line instead.

use crate::workbench::*;
use gpui_kit::component::input::{GoToDefinition, Replace, Search, ShowCompletions, ShowHover};
use gpui_kit::{Action, SharedString};
use std::path::{Path, PathBuf};

/// Where a palette command's action is dispatched.
#[derive(Clone, Copy, PartialEq)]
pub enum Target {
    /// Handled by the workbench: the palette dispatches it directly.
    Workbench,
    /// Handled by the active editor, which is focused first. The key that
    /// does the same in the editor is shown as a hint.
    Editor(&'static str),
}

pub struct Cmd {
    pub label: &'static str,
    pub action: fn() -> Box<dyn Action>,
    pub target: Target,
}

macro_rules! cmd {
    ($label:expr, $action:expr) => {
        Cmd {
            label: $label,
            action: || Box::new($action),
            target: Target::Workbench,
        }
    };
    ($label:expr, $action:expr, editor $hint:expr) => {
        Cmd {
            label: $label,
            action: || Box::new($action),
            target: Target::Editor($hint),
        }
    };
}

/// The palette's commands. AI commands only when the assistant is on.
pub fn commands(ai: bool) -> Vec<Cmd> {
    let mut all = vec![
        cmd!("File: New File", NewFile),
        cmd!("File: New Board", NewBoard),
        cmd!("File: Open File…", OpenFile),
        cmd!("File: Open Folder…", OpenFolder),
        cmd!("File: Save", Save),
        cmd!("File: Save As…", SaveAs),
        cmd!("File: Close Tab", CloseTab),
        cmd!("Go to File…", QuickOpen),
        cmd!("Go to Line…", GoToLine),
        cmd!("Find", Search, editor "Ctrl+F"),
        cmd!("Replace", Replace, editor "Ctrl+H"),
        cmd!("Find in Folder", FindInFolder),
        cmd!("View: Show Explorer", ShowExplorer),
        cmd!("View: Toggle Sidebar", ToggleExplorer),
        cmd!("View: Next Tab", NextTab),
        cmd!("View: Reopen Closed Tab", ReopenClosedTab),
        cmd!("View: Pin or Unpin Tab", TabPin),
        cmd!("View: Close Other Tabs", TabCloseOthers),
        cmd!("View: Close Tabs to the Right", TabCloseRight),
        cmd!("View: Close Saved Tabs", TabCloseSaved),
        cmd!("File: New File in Folder…", ExplorerNewFile),
        cmd!("File: New Folder…", ExplorerNewFolder),
        cmd!("File: Rename…", ExplorerRename),
        cmd!("File: Move to Trash", ExplorerDelete),
        cmd!("File: Copy Path", ExplorerCopyPath),
        cmd!("File: Copy Relative Path", ExplorerCopyRelativePath),
        cmd!("File: Reveal in Explorer", RevealActiveFile),
        cmd!("View: Previous Tab", PrevTab),
        cmd!("View: Toggle Word Wrap", ToggleSoftWrap),
        cmd!("View: Toggle Whitespace", ToggleWhitespace),
        cmd!("View: Toggle Line Numbers", ToggleLineNumbers),
        cmd!("Markdown: Toggle Preview", TogglePreview),
        cmd!("Diagram: Export SVG…", ExportDiagram),
        cmd!("Board: Show Board / Text", ToggleBoardSource),
        cmd!("Board: Insert Mermaid from Clipboard", BoardInsertMermaid),
        cmd!("Board: Zoom to Fit", BoardZoomFit),
        cmd!("Preferences: Open Settings", OpenSettings),
        cmd!("Preferences: Dark Theme", ThemeDark),
        cmd!("Preferences: Light Theme", ThemeLight),
        cmd!("Preferences: Theme Follows System", ThemeSystem),
        cmd!("Terminal: Toggle Terminal", ToggleTerminal),
        cmd!("Terminal: New Terminal", NewTerminal),
        cmd!("Terminal: Kill Terminal", KillTerminal),
        cmd!("Terminal: Run Selected Text", RunSelectionInTerminal),
        cmd!("Git: Show Source Control", ShowGit),
        cmd!("Git: Commit", GitCommit),
        cmd!("Git: Refresh", GitRefresh),
        cmd!("Git: Fetch", GitFetch),
        cmd!("Git: Pull", GitPull),
        cmd!("Git: Push", GitPush),
        cmd!("Git: Switch Branch…", GitSwitchBranch),
        cmd!("AI: Show Assistant", ShowAi),
        cmd!("AI: New Chat", AiNewChat),
        cmd!("AI: Stop", AiStop),
        cmd!("AI: Set API Key…", AiSetKey),
        cmd!("AI: Delete API Key", AiDeleteKey),
        cmd!("AI: Attach Selection", AiAttachSelection),
        cmd!("AI: Attach File", AiAttachFile),
        cmd!("AI: Attach Problems", AiAttachProblems),
        cmd!("AI: Attach Terminal Output", AiAttachTerminal),
        cmd!("AI: Explain Code", AiExplain),
        cmd!("AI: Explain Errors", AiExplainErrors),
        cmd!("AI: Generate Code", AiGenerate),
        cmd!("AI: Refactor", AiRefactor),
        cmd!("AI: Optimise", AiOptimise),
        cmd!("AI: Generate Documentation", AiDocument),
        cmd!("AI: Add Comments", AiComments),
        cmd!("AI: Write Unit Tests", AiTests),
        cmd!("AI: Summarise Document", AiSummarise),
        cmd!("AI: Translate Code", AiTranslate),
        cmd!("AI: Explain Terminal Output", AiTerminalOutput),
        cmd!("AI: Analyse Logs", AiLogs),
        cmd!("AI: Explain Configuration", AiConfig),
        cmd!("AI: Generate Regular Expression", AiRegex),
        cmd!("AI: Create Mermaid Diagram", AiMermaid),
        cmd!("Language Server: Start", LspStart),
        cmd!("Language Server: Stop All", LspStop),
        cmd!("Problems: Show", ShowProblems),
        cmd!("Go to Definition", GoToDefinition, editor "F12"),
        cmd!("Show Hover", ShowHover, editor "Ctrl+K Ctrl+I"),
        cmd!("Trigger Suggest", ShowCompletions, editor "Ctrl+Space"),
        cmd!("Quit", Quit),
    ];
    if !ai {
        all.retain(|c| !c.label.starts_with("AI:"));
    }
    all
}

/// One row of quick open.
#[derive(Clone)]
pub enum QuickItem {
    File {
        path: PathBuf,
        name: SharedString,
        dir: SharedString,
    },
    Line(u32),
    /// Shown when nothing matches, or the query can't be used.
    Note(SharedString),
}

impl QuickItem {
    pub fn file(path: &Path, root: Option<&Path>) -> Self {
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.display().to_string());
        let dir = path
            .parent()
            .map(|p| match root.and_then(|r| p.strip_prefix(r).ok()) {
                Some(rel) => rel.display().to_string(),
                None => p.display().to_string(),
            });
        QuickItem::File {
            path: path.to_path_buf(),
            name: name.into(),
            dir: dir.unwrap_or_default().into(),
        }
    }

    pub fn label(&self) -> SharedString {
        match self {
            QuickItem::File { name, .. } => name.clone(),
            QuickItem::Line(n) => format!("Go to line {n}").into(),
            QuickItem::Note(t) => t.clone(),
        }
    }
}

/// The rows for `query`.
///
/// - `:N` goes to line N of the active document.
/// - An empty query lists open documents, then recent files.
/// - Otherwise files of the folder (relative paths in `files`), open
///   documents and recent files are matched fuzzily.
pub fn quick_items(
    query: &str,
    root: Option<&Path>,
    files: &[String],
    open_and_recent: &[PathBuf],
    line_count: Option<usize>,
) -> Vec<QuickItem> {
    const LIMIT: usize = 60;
    let query = query.trim();
    if let Some(rest) = query.strip_prefix(':') {
        let Some(lines) = line_count else {
            return vec![QuickItem::Note("Open a text file to go to a line".into())];
        };
        return match rest.trim().parse::<u32>() {
            Ok(n) if n >= 1 && (n as usize) <= lines => vec![QuickItem::Line(n)],
            _ => vec![QuickItem::Note(
                format!("Type a line number from 1 to {lines}").into(),
            )],
        };
    }
    let mut out: Vec<QuickItem> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut push = |path: PathBuf, out: &mut Vec<QuickItem>| {
        if seen.insert(path.clone()) {
            out.push(QuickItem::file(&path, root));
        }
    };
    if query.is_empty() {
        for p in open_and_recent.iter().take(LIMIT) {
            push(p.clone(), &mut out);
        }
        return out;
    }
    // Open and recent files outside the folder are matched on their full
    // path; folder files on their path relative to the folder.
    let outside: Vec<String> = open_and_recent
        .iter()
        .filter(|p| root.is_none_or(|r| !p.starts_with(r)))
        .map(|p| p.display().to_string())
        .collect();
    let mut candidates: Vec<String> = files.to_vec();
    candidates.extend(outside);
    for c in crate::fuzzy::top(query, &candidates, LIMIT) {
        let p = Path::new(c);
        let full = if p.is_absolute() {
            p.to_path_buf()
        } else {
            match root {
                Some(r) => r.join(p),
                None => continue,
            }
        };
        push(full, &mut out);
    }
    if out.is_empty() {
        out.push(QuickItem::Note("No matching files".into()));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn go_to_line() {
        let items = quick_items(":12", None, &[], &[], Some(20));
        assert!(matches!(items[..], [QuickItem::Line(12)]));
        let items = quick_items(":99", None, &[], &[], Some(20));
        assert!(matches!(items[..], [QuickItem::Note(_)]));
        let items = quick_items(":3", None, &[], &[], None);
        assert!(matches!(items[..], [QuickItem::Note(_)]));
    }

    #[test]
    fn folder_files_and_recent_outside() {
        let root = Path::new("/w");
        let files = s(&["src/main.rs", "docs/readme.md"]);
        let recent = vec![
            PathBuf::from("/elsewhere/mainly.txt"),
            PathBuf::from("/w/src/main.rs"),
        ];
        let items = quick_items("main", Some(root), &files, &recent, None);
        let paths: Vec<PathBuf> = items
            .iter()
            .filter_map(|i| match i {
                QuickItem::File { path, .. } => Some(path.clone()),
                _ => None,
            })
            .collect();
        assert!(paths.contains(&PathBuf::from("/w/src/main.rs")));
        assert!(paths.contains(&PathBuf::from("/elsewhere/mainly.txt")));
        // Recent files inside the folder aren't listed twice.
        assert_eq!(paths.len(), 2);
    }

    #[test]
    fn empty_query_lists_open_and_recent() {
        let recent = vec![PathBuf::from("/a/x.txt"), PathBuf::from("/a/x.txt")];
        let items = quick_items("", None, &[], &recent, None);
        assert_eq!(items.len(), 1);
        let none = quick_items("zzz", None, &[], &recent, None);
        assert!(matches!(none[..], [QuickItem::Note(_)]));
    }

    #[test]
    fn every_command_has_a_label() {
        assert!(commands(false).len() < commands(true).len());
        // Every AI action is in the palette under its title.
        for a in crate::ai::ACTIONS {
            let label = format!("AI: {}", a.title);
            assert!(commands(true).iter().any(|c| c.label == label), "{label}");
        }
        let cmds = commands(true);
        let mut labels: Vec<_> = cmds.iter().map(|c| c.label).collect();
        labels.sort();
        labels.dedup();
        assert_eq!(labels.len(), cmds.len());
    }
}
