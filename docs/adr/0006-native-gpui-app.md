# 0006: Rebuild the desktop app natively on GPUI

**Status:** Accepted. Supersedes [0001](0001-tauri-and-codemirror.md) for
the desktop app once the native app reaches parity; until then both apps
are kept.

## Context

Saras exists to be faster than the other editors people use for notes and
code. Measurements (docs/PERFORMANCE.md) showed that the Tauri app can't
get there. The system webview takes about 575 ms to start before any Saras
code runs. The release build opens a 1 KB file in about 1.1 s, where
Mousepad takes about 0.15–0.2 s. A read-only GPUI prototype
(`prototypes/gpui-viewer`) opened the same files in about 90–105 ms,
whatever their size, up to 1 GB.

## Decision

- Build the desktop app as a native Rust program in `apps/native`, drawn
  with **GPUI 0.3** (the GPU UI framework from the Zed editor).
- Use **gpui-kit 1.0** (Apache-2.0) for widgets: the code editor (rope
  buffer, tree-sitter highlighting, line numbers), tabs, theme and prompts.
- Reuse the existing Rust crates unchanged: `saras-file-service` (reading,
  encodings, atomic saves, conflict checks), `saras-large-file`, and later
  the search, Git, terminal, LSP, secrets and AI crates.
- `apps/native` is its own Cargo workspace with its own pinned toolchain,
  because GPUI needs a newer Rust than the Tauri app uses.
- Keep the Tauri app until the native app has the same features, then
  retire it (roadmap N6). The web app (Phase 5) can still reuse the React
  UI.

## Alternatives considered

- **Keep Tauri and optimise.** The webview start-up alone is longer than
  a native editor's whole open time, so this can't reach the goal.
- **egui / iced / Slint.** These are viable native toolkits, but none ships
  an editor that handles large files and syntax highlighting. GPUI is
  built for exactly that, and Zed shows that it works.
- **Fork Zed.** Zed is GPL-3.0/AGPL-3.0 and much larger than Saras needs.
  Only Apache-2.0 crates (gpui, gpui-kit) are used.

## Consequences

- There is no webview and no IPC boundary in the native app. The UI calls
  the Rust crates directly, so the path-grant checks of ADR 0002 are not
  needed: the app only touches paths that the user picked or passed on the
  command line.
- Features that depend on web libraries (Mermaid, Excalidraw, Markdown
  preview) need a different approach. The plan is an on-demand webview
  that is only started when such a document is opened (roadmap N5).
- GPUI is young (0.x), and gpui-kit pins one exact GPUI version.
  Upgrades will need work.
- On Linux, GPUI's file dialogs go through the XDG desktop portal. Without
  a portal, Open/Save As report an error in the status bar.
