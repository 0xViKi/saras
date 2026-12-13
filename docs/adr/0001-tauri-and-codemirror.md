# 0001: Tauri 2 shell with a CodeMirror 6 editor

**Status:** Accepted

## Context

Saras must run on Windows and Linux as a desktop app, and later as a web
app sharing most of its UI. It must start quickly, stay small, and keep
file and process access out of the UI layer.

## Decision

- Desktop shell: **Tauri 2** (Rust backend, system webview: WebView2 on
  Windows, WebKitGTK on Linux).
- UI: **React 19 + TypeScript**, built with Vite.
- Editor: **CodeMirror 6**.

## Alternatives considered

- **Electron:** mature, with one Chromium everywhere, but it ships a
  browser per app (larger install, more memory), and Node in the main
  process makes least-privilege harder to keep.
- **Monaco:** VS Code's editor, with rich features, but heavy, hard to
  theme from CSS variables, weak on mobile and in WebKit, and built around
  its own worker and model architecture. CodeMirror 6 is modular, works
  well in WebKitGTK, has an incremental parser (Lezer), and its state is
  immutable and serialisable, which suits collaboration later.

## Consequences

- WebKitGTK and WebView2 differ in rendering and in JS features; the
  build targets Safari 15 on Linux and Chrome 105 on Windows.
- Rust owns all OS access, which keeps the security boundary in one place.
- The same React and CodeMirror code can be served by the future web app.
- E2E tests run through tauri-driver, which supports Linux and Windows
  but not macOS.
