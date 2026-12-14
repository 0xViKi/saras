# GPUI viewer prototype

This program checks one thing: how fast a natively drawn Saras could open
a large file. It's read-only and is not part of the Saras application or
its workspace build.

- **Window and drawing:** [GPUI](https://crates.io/crates/gpui) 0.3, the
  GPU-drawn UI framework used by Zed. On Linux it renders through wgpu;
  on Windows through DirectX 11.
- **File reading:** the unchanged `saras-large-file` crate from Saras's
  large-file mode. A background thread indexes line starts, the first
  screen is read before the index is finished, and only visible lines are
  read and laid out (in 256-line chunks, at most 64 kept in memory).
- **What it shows:** line numbers, the text in a monospace font, and a
  status bar with size and line count. It scrolls with the mouse wheel,
  arrows, Page Up/Down and Ctrl+Home/End.
- **Timing log:** `SARAS_PERF=1`, or `SARAS_PERF=<file>`, logs `main`,
  `app-ready`, `window-open` and `files-painted` in the same format as
  Saras's own log: process id, mark name and time only.

## Build and run

GPUI tracks the latest stable Rust, so this folder pins its own toolchain
(`rust-toolchain.toml`). The main workspace keeps its own.

```bash
cd prototypes/gpui-viewer
cargo build --release
```

```bash
target/release/saras-gpui-viewer ~/bench/test-100M.txt
```

On Linux you need the X11/Wayland keyboard library and a working Vulkan
or OpenGL driver. On Debian/Ubuntu:

```bash
sudo apt-get install libxkbcommon-x11-dev libvulkan1
```

Windows needs no extra packages. The Windows build has not been tried yet.

## Results

See "Native prototype (GPUI)" in [docs/PERFORMANCE.md](../../docs/PERFORMANCE.md).
