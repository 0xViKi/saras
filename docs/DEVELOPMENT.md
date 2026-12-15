# Development

## Toolchain

| Tool | Version used |
|---|---|
| Rust | stable (1.97 tested), pinned via `rust-toolchain.toml` |
| Node.js | 22 LTS (22.23 tested) |
| pnpm | 10 (10.28 tested) |

### Linux system packages (Debian/Ubuntu)

```bash
sudo apt-get install -y libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev libssl-dev libxdo-dev build-essential pkg-config file
```

Fedora and Arch package names are listed in the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

### Windows

Install the Microsoft C++ Build Tools ("Desktop development with C++") and
make sure the WebView2 runtime is present (it ships with Windows 10 21H2+
and Windows 11). Windows builds have **not** been tested yet.

## Native app (`apps/native`)

The native GPUI app is its own Cargo workspace with its own toolchain
(`apps/native/rust-toolchain.toml`, Rust 1.100.1, which rustup installs on
first use). Build and test it from its folder:

```bash
cd apps/native
cargo build --release
cargo test
cargo clippy --all-targets -- -D warnings
```

Run it with files or a folder to open:

```bash
apps/native/target/release/saras-native path/to/folder path/to/file.rs
```

Linux needs these extra packages for GPUI (X11 and Wayland):

```bash
sudo apt-get install -y libxkbcommon-x11-dev libxkbcommon-dev libwayland-dev libvulkan-dev
```

Open and Save As use the XDG desktop portal on Linux; without one (for
example under a bare Xvfb), the status bar shows the error and the
dialogs don't open. `SARAS_PERF` works as for the Tauri app, with the
marks `main`, `app-ready`, `window-open`, `first-paint` and
`files-painted`.

The native app keeps `settings.json` and `state.db` (session, recent files,
backups of unsaved text) in `~/.local/share/dev.saras.workstation/native/`
on Linux and `%APPDATA%\dev.saras.workstation\native\` on Windows. Set
`SARAS_NATIVE_HOME` to use another folder, for tests and benchmarks that
mustn't touch your own session:

```bash
SARAS_NATIVE_HOME=/tmp/saras-test apps/native/target/release/saras-native
```

Without a window manager (for example a bare Xvfb), GPUI windows are never
active, and the editor then draws no cursor or selection. Run a small
window manager such as openbox when checking those by screenshot.

The shared diagram and board crates are in the main workspace and also
build for WebAssembly (the web client will use them). Check both after a
change:

```bash
cargo test -p saras-diagram -p saras-board
rustup target add wasm32-unknown-unknown
cargo check --target wasm32-unknown-unknown -p saras-diagram -p saras-board
```

`cargo run -p saras-diagram --example to_svg < diagram.mmd > out.svg`
draws a Mermaid file as SVG, which is handy for checking a layout change.
The native app's Markdown parse speed test is
`cargo test --release -- --ignored --nocapture markdown_speed` (in
`apps/native`).

To try the language-server support, install any server on PATH (for
example `pyright-langserver` with `npm install -g pyright`), open a folder
with a matching file, and run "Language Server: Start" from the command
palette. The Git panel needs `git` on PATH (or `gitPath` in the settings).

To try the AI assistant without a cloud account, run a local server such
as Ollama (`ollama serve`, then `ollama pull llama3.2`) and add
`"aiProviders": { "ollama": { "kind": "ollama", "model": "llama3.2" } }`
to the settings. Local servers need no key and no consent. On Linux the
key store is the Secret Service (GNOME Keyring or KWallet); without one,
"AI: Set API Key…" keeps the key until Saras quits.

## Common tasks

Install dependencies:

```bash
pnpm install
```

Run the desktop app with hot reload:

```bash
pnpm dev
```

Typecheck all TypeScript packages:

```bash
pnpm typecheck
```

Run the frontend unit tests (Vitest):

```bash
pnpm test
```

Run the Rust tests:

```bash
pnpm test:rust
```

Lint Rust (clippy with warnings as errors, plus a rustfmt check):

```bash
pnpm lint:rust
```

Regenerate the TypeScript IPC types after changing a Rust type that
derives `TS`:

```bash
pnpm gen:types
```

Time workspace search on a folder (release build; add `--regex` for a
regular expression and `--no-ignore` to include ignored and hidden files):

```bash
cargo run --release -p saras-search --example search_bench -- <folder> <pattern>
```

Time large-file mode (`--make <file> <megabytes>` generates a test log
first) and file hashing:

```bash
cargo run --release -p saras-large-file --example large_bench -- <file> [pattern]
```

```bash
cargo run --release -p saras-tools --example hash_bench -- <file> [md5|sha1|sha256|sha384|sha512...]
```

Build a release bundle (`.deb`, `.rpm`, AppImage on Linux; NSIS and MSI on
Windows):

```bash
pnpm build
```

## End-to-end tests

The e2e suite drives the real application through
[tauri-driver](https://v2.tauri.app/develop/tests/webdriver/) and
WebdriverIO. It runs on Linux (WebKitWebDriver). tauri-driver does not
support macOS.

One-time setup:

```bash
cargo install tauri-driver --locked
```

```bash
sudo apt-get install -y webkit2gtk-driver xvfb
```

Build the debug binary, then run the suite:

```bash
cd apps/desktop && pnpm tauri build --debug --no-bundle
```

```bash
pnpm test:e2e
```

Each test gets its own temporary home, XDG directories and database, so
the suite never touches your real settings. If `DISPLAY` is not set, the
harness starts Xvfb itself. Set `SARAS_BINARY` to test a different build.

The language-server and Git tests need `git` on `PATH`; the
TypeScript language server they use is a dev dependency of `tests/e2e`,
so `pnpm install` provides it.

The AI tests (`specs/ai.e2e.mjs`) talk to a local test server
(`fixtures/aiServer.mjs`) and keep keys in a real Secret Service: they
start a private D-Bus session with an unlocked gnome-keyring. They are
skipped if these are missing:

```bash
sudo apt-get install -y dbus gnome-keyring libsecret-tools
```

The diagram tests answer the native save dialog with xdotool (the export
checks are skipped without it):

```bash
sudo apt-get install -y xdotool
```

The credential-store unit test in `saras-secrets` writes to the real
keychain, so it runs only when asked:

```bash
SARAS_KEYRING_TEST=1 cargo test -p saras-secrets real_keychain
```

Known WebKitWebDriver quirk: it can drop a repeated keystroke ("gamma"
arrives as "gama"). Test strings avoid doubled letters.

## Logging

The Rust side logs with `tracing`. Set `SARAS_LOG` to a filter, for
example:

```bash
SARAS_LOG=saras=debug,saras_file_service=trace pnpm dev
```

## Start-up timing

`SARAS_PERF=1` prints start-up marks to stderr; `SARAS_PERF=<file>`
appends them to a file instead (use this on Windows, where release builds
have no console). Files and folders named on the command line are opened
after the session is restored:

```bash
SARAS_PERF=1 target/release/saras ~/bench/test-10M.txt
```

The marks and the benchmark scripts in `scripts/bench/` are described in
[PERFORMANCE.md](PERFORMANCE.md).

## Data location

The SQLite database (`saras.db`) lives in the Tauri app data directory:
`~/.local/share/dev.saras.workstation/` on Linux and
`%APPDATA%\dev.saras.workstation\` on Windows. Deleting it resets
settings, recents, the session and hot-exit recovery data.

## Coding conventions

- Rust: `unsafe_code = "forbid"` workspace-wide, clippy `all` as warnings
  (errors in `pnpm lint:rust`), rustfmt with `max_width = 100`.
- TypeScript: `strict`, `noUncheckedIndexedAccess`,
  `verbatimModuleSyntax`. Packages are consumed as TypeScript source, so
  there is no per-package build step.
- A user-visible feature that is not implemented must be shown as
  unavailable, never faked.
