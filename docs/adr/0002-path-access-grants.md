# 0002: Path access grants enforced in Rust

**Status:** Accepted

## Context

Tauri's `fs` plugin scopes are static (configured at build time) or
broadly widened at runtime. An editor needs access to whatever folders the
user opens, and nothing else, even if the webview were compromised by
malicious file content.

## Decision

The app does not use the `fs` plugin. All file access goes through app
commands that check every path against an `AccessRegistry` held in Rust:

- Grants are created only by user actions handled in Rust: native dialogs,
  OS drag and drop, and the recent list (which only grant functions write).
- Paths are canonicalised (symlinks resolved) before the check.
- Creating, renaming and deleting additionally require a path inside a
  granted workspace root.

## Consequences

- The UI cannot read `~/.ssh` or any other path the user did not choose,
  even with arbitrary script execution.
- Symlinks pointing outside a workspace are refused from the explorer.
- Session restore relies on the recent list to re-grant paths; anything in
  that list stays reachable until removed.
- New features that need file access (search, Git, LSP) must go through
  the same registry.
