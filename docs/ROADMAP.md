# Roadmap and current limitations

## Phases

| Phase | Scope | Status |
|---|---|---|
| 0 | Architecture, monorepo, toolchain, docs, ADRs | **Done** |
| 1 | Desktop shell, layout, themes, explorer, open/edit/save, tabs, session restore, hot exit, settings | **Done** (Linux tested) |
| 2 | Split editor groups, vertical tabs, large-file mode and hex view, workspace search and replace, formatting, encoding/transform tools, Vim and Emacs keymaps, keybinding editor, integrated terminal | Planned |
| 3 | Language servers (LSP), Git (status, diff, staging, blame, history) | Planned |
| 4 | AI assistant (pluggable providers, keys in the OS keychain), Excalidraw and Mermaid diagrams | Planned |
| 5 | Plugin system with permission manifests, packaging and auto-update | Planned |
| 6 | Web app (Axum + PostgreSQL), real-time collaboration | Planned |

## Known limitations of Phase 1

These are real gaps, not bugs to discover:

- **Windows is untested.** The code avoids Unix-only APIs and handles
  Windows path rules (reserved names, illegal characters, drive paths), but
  no Windows build has been run. There is no CI yet.
- **macOS** is not a target and has not been built.
- **Files over 32 MiB** are refused with a clear message. There is no
  large-file mode yet, and no hex viewer: binary files show a "binary
  file" notice instead of opening.
- **Keymaps:** only the VS Code-style default keymap. Vim and Emacs are
  listed in settings as "Not available yet". There is no keybinding editor
  and no custom keybindings.
- **Layout:** one editor group, horizontal tabs only. There is no split
  view, no vertical tabs, and no bottom panel (terminal, problems, output).
- **Settings:** global only. There is no workspace-scoped settings UI and
  no `.saras/settings.json` file.
- **Themes:** five built-in themes. Custom theme import is not exposed in
  the UI yet, though the validator for it exists in `@saras/themes`.
- **Search:** find and replace within the current file only. There is no
  workspace-wide search.
- **Conflict detection** compares modification time (ms) and size. An
  external edit that keeps both the same is not detected. Content hashing
  is a possible later addition.
- **Mixed line endings** are flagged in the status bar and, on save,
  normalised to the file's dominant line ending.
- **Symlinks** that point outside the workspace are refused from the
  explorer (see [SECURITY.md](SECURITY.md)). Open them with Open File (Ctrl+O).
- **Recent paths** remain accessible to the UI until removed from the
  recent list. This is what lets the session restore without asking.
- **Performance** is measured only for startup on a debug build (see
  [PERFORMANCE.md](PERFORMANCE.md)).
