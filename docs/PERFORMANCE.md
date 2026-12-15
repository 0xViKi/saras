# Performance

This file records only what has been measured, how it was measured, and
the design choices made for performance. Unmeasured claims don't belong
here.

## Measurements

Environment for all numbers below: Linux container, 4 vCPU (Xeon
2.30 GHz), Xvfb (software rendering), WebKitGTK 4.1, **debug** build of
the Rust shell with an unminified frontend. A release build on a desktop
machine with GPU compositing is expected to be faster, but that has not
been measured yet.

| Metric | Result | Method |
|---|---|---|
| Navigation start → UI ready | 201–218 ms (5 runs, median 205 ms) | `performance.mark("saras:ready")` read over WebDriver; empty session |
| Launch → ready, including WebDriver session setup | 980–1012 ms (5 runs) | Wall clock around `Harness.launch()` in `tests/e2e/harness.mjs` |
| Production frontend main chunk | 786 KB (252 KB gzip) | `vite build`; language grammars are separate lazy chunks |

### Workspace search

Same machine, **release** build of `saras-search`, warm file cache,
measured with `cargo run --release -p saras-search --example
search_bench -- <folder> <pattern> [--regex] [--no-ignore]` on this
repository.

| Search | Files searched | Matches | Total | First result |
|---|---|---|---|---|
| `function`, ignore files on | 250 (8 binary skipped) | 452 in 92 files | 33–36 ms | 1.3–1.6 ms |
| `fn\s+\w+\(` (regex), ignore files on | 250 | 191 in 28 files | 34 ms | 6.1 ms |
| `function`, ignore files off (includes `target/`, 9.5 GB, and `node_modules/`, 325 MB) | 2,638 text (9,525 binary skipped) | 9,180 in 346 files | 3.7 s | 1.0 ms |
| no match, ignore files off | 2,638 text (9,525 binary skipped) | 0 | 1.0 s | – |

Binary files are recognised from their first 8 KB; before this check was
added, the last row took 22.8 s because every binary file was read in
full. The UI receives results in batches and renders them in a
virtualised list.

"UI ready" is set in `bootstrap.ts` after the first `bootstrap` IPC call,
the session restore and the first render. Process start before navigation
is not included in the first row.

To reproduce the startup numbers, launch the app through the e2e harness
and read the mark:

```js
const browser = await harness.launch();
await browser.execute(() => performance.getEntriesByName("saras:ready")[0].startTime);
```

### Large-file mode (Phase 3)

Release build, measured with `cargo run --release -p saras-large-file
--example large_bench -- <file> [pattern]` on a generated 1 GiB log
(12,088,700 lines; `--make <file> 1024` creates it), warm file cache.

| Operation | Result |
|---|---|
| Open and read the first 60 lines | 0.5 ms |
| Full line index (in the background; the file is usable before it ends) | 266 ms |
| Read 60 lines in the middle / at the end | 0.28 ms / 0.03 ms |
| Search, no matches | 1.7 s |
| Search, 1,213 matches | 2.0 s |

The editor's own limit stays at 32 MiB by default; bigger files open in
this mode (setting `files.largeFileMode`).

### File hashing (Phase 3)

Release build, `cargo run --release -p saras-tools --example hash_bench
-- <file> [algorithm...]`, same 1 GiB file, warm cache, 1 MB chunks. The
CPU has SHA extensions, which is why SHA-1 and SHA-256 beat MD5.

| Algorithms | Throughput |
|---|---|
| MD5 | 420 MB/s |
| SHA-1 | 1,170 MB/s |
| SHA-256 | 1,104 MB/s |
| SHA-512 | 441 MB/s |
| MD5 + SHA-256 in one pass | 313 MB/s |

### Formatting (Phase 3)

Debug app in the real webview: Format Document on a generated 228 KB,
2,500-line JavaScript file took 1.08 s from the command to the edit
being applied, including starting the worker and loading Prettier for
the first time. Later runs were not measured reliably and are not
reported.

### Start-up timing log

`SARAS_PERF=1` writes one line per start-up mark to stderr;
`SARAS_PERF=<file>` appends them to that file instead (Windows release
builds have no console). The log is off by default. A line looks like
this:

```text
saras-perf pid=2725 mark=files-painted ms=1375.2
```

`ms` counts from the start of `main`. That excludes the time the OS
spends loading the executable and its libraries, so external timing (see
below) gives larger numbers. The marks, in order:

| Mark | Meaning |
|---|---|
| `main` | `main` entered (always 0) |
| `setup` | Native set-up done: database open, command-line paths granted |
| `page-load-started` | The webview started loading the UI |
| `page-load-finished` | The UI's HTML and scripts finished loading |
| `bootstrap` | The UI's code is running and asked for its start-up data |
| `first-paint` | The first UI frame was painted |
| `ready` | Session restored and command-line paths opened; the window accepts input |
| `files-painted` | Files named on the command line are open and their text painted (only when files were given) |

The log holds only the process id, mark names and times; no paths,
file names or contents (see [SECURITY.md](SECURITY.md)).

One run of the debug build under Xvfb, opening a 1 MB file:

| main | setup | page-load-started | page-load-finished | bootstrap | first-paint | ready | files-painted |
|---|---|---|---|---|---|---|---|
| 0 | 147 | 731 | 852 | 1029 | 1167 | 1326 | 1375 ms |

The 580 ms between `setup` and `page-load-started` is the webview
starting. In a debug build the UI is served unminified.

### Comparing with other editors

`scripts/bench/` holds the tools (see its README):

- `make-files.py` or `make-files.ps1` write test files from 1 KB to 1 GB.
- `bench.sh` (Linux, X11) and `bench.ps1` (Windows) start each editor with
  a file. Each one times how long a visible window titled with the file
  name takes to appear, adds Saras's own `files-painted` time when present,
  and sums the memory of the editor's processes. It prints a Markdown
  table of medians.

The scripts only measure and stop processes they started themselves,
tracked by PID. They never stop anything by name or window title.

A first check with `bench.sh` in the development container: debug Saras
against Mousepad 0.6 (a GTK text editor), Xvfb, warm cache, 5 runs after
1 warm-up, memory as PSS after 2 s. This is not a release-build
comparison; it shows that the method works and roughly where Saras
stands:

| Editor | File | Open (median) | Range | Saras `files-painted` | Memory |
|---|---|---|---|---|---|
| Saras (debug) | 1 KB | 1268 ms | 658–1298 ms | 1269 ms | 287 MB |
| Mousepad | 1 KB | 193 ms | 183–216 ms | – | 68 MB |
| Saras (debug) | 10 MB | 1651 ms | 1280–1742 ms | 1651 ms | 324 MB |
| Mousepad | 10 MB | 463 ms | 433–479 ms | – | 113 MB |
| Saras (debug) | 100 MB | 1604 ms | 1089–1652 ms | 1603 ms | 327 MB |
| Mousepad | 100 MB | 2789 ms | 2732–2844 ms | – | 470 MB |

Release build, same setup (5 runs after 1 warm-up, memory PSS after 2 s):

| Editor | File | Open (median) | Range | Saras `files-painted` | Memory |
|---|---|---|---|---|---|
| Saras (release) | 1 KB | 1126 ms | 998–1136 ms | 1131 ms | 263 MB |
| Mousepad | 1 KB | 196 ms | 179–205 ms | – | 68 MB |
| Saras (release) | 10 MB | 1278 ms | 1099–1306 ms | 1296 ms | 299 MB |
| Mousepad | 10 MB | 438 ms | 437–458 ms | – | 114 MB |
| Saras (release) | 100 MB | 1253 ms | 1250–1285 ms | 1260 ms | 309 MB |
| Mousepad | 100 MB | 2721 ms | 2702–2749 ms | – | 471 MB |

Release start-up marks, 1 KB file, 3 runs: `setup` 103–115, `page-load-started`
679–690, `page-load-finished` 713–720, `bootstrap` 845–851, `first-paint`
961–967, `ready` 1057–1062, `files-painted` 1090–1095 ms. About 575 ms
(`setup` to `page-load-started`) is WebKitGTK starting its web process
under software rendering; the release build barely changes it.

As expected for a webview application, Saras starts more slowly and uses
more memory than a native GTK editor for small files. From 100 MB it is
faster and smaller, because large-file mode (above 32 MiB) pages the file
instead of loading it. Real hardware with GPU compositing, and Windows,
are still to be measured.

### Native prototype (GPUI)

`prototypes/gpui-viewer` is a read-only native viewer: GPUI 0.3 for the
window and drawing, and the unchanged `saras-large-file` crate for the
file. It was benchmarked with `scripts/bench/bench.sh` against the
release build of Saras and against Mousepad. Same container: Xvfb, no
GPU (Mesa software rendering), warm cache, 5 runs after 1 warm-up (3 runs
for 1 GB), memory as PSS after 2 s.

| File | GPUI prototype | Saras (release) | Mousepad |
|---|---|---|---|
| 1 KB | **88 ms**, 125 MB | 1158 ms, 259 MB | 186 ms, 69 MB |
| 10 MB | **106 ms**, 126 MB | 1338 ms, 297 MB | 434 ms, 116 MB |
| 100 MB | **104 ms**, 127 MB | 1330 ms, 307 MB | 2575 ms, 473 MB |
| 1 GB | **98 ms**, 127 MB | 1047 ms, 269 MB | not run |

Prototype start-up marks (1 KB file, 3 warm runs): `app-ready` 11–24 ms,
`window-open` 86–119 ms, `files-painted` 93–125 ms. Open time doesn't
depend on file size, because only the visible lines are read; the line
index finishes in the background. On the first run after the build,
creating the OpenGL context in Mesa's software renderer took about 700 ms.
Later runs were fast.

Notes on these numbers:

- They come from software rendering, not a GPU. On real hardware all three
  editors should start faster, and the prototype's memory moves partly
  into the GPU driver. Some of its 125 MB is likely Mesa's software
  renderer, so the memory comparison with Mousepad isn't settled until
  it's measured on real hardware.
- The prototype is a viewer only. It has no editing, syntax highlighting,
  tabs, explorer or settings, and a full editor would start somewhat
  later. Even so, it's 10× faster than the current Saras: the web engine
  alone takes longer to start than the whole prototype.
- Windows has not been tried.

### Native app (GPUI), first milestone

`apps/native` is the native rebuild (ADR 0006). Its first milestone (N1) has
an editor with syntax highlighting, tabs, an explorer and a status bar, and
opens files over 32 MiB in the large-file viewer. It was benchmarked with
`scripts/bench/bench.sh` in the same container and run as the table above:
Xvfb, Mesa software rendering, warm cache, 5 runs after 1 warm-up, memory
as PSS after 2 s.

| File | Native (N1) | Saras (Tauri, release) | Mousepad |
|---|---|---|---|
| 1 KB | **93 ms**, 142 MB | 1078 ms, 408 MB | 154 ms, 69 MB |
| 10 MB (190K lines, in the editor) | **134 ms**, 188 MB | 1223 ms, 466 MB | 366 ms, 116 MB |
| 100 MB (large-file viewer) | **91 ms**, 139 MB | 1199 ms, 457 MB | 2489 ms, 474 MB |

- "Open ms" is when the window shows the file name. The native app's own
  `files-painted` mark was 100 ms, 244 ms and 95 ms: for the 10 MB file the
  editor needs another 110 ms to build its buffer and first frame.
- Typing 20 characters at the end of the 10 MB file used 450 ms of CPU,
  against 340 ms for a 1 KB file (software rendering in both cases). The
  dirty check compares lengths first and hashes the buffer only when they
  match.
- The Tauri memory figures are higher here than in the prototype table:
  this run measured all of its processes 2 s after the window appeared,
  while the web view was still busy.
- Memory is again measured under software rendering, so it is not settled
  against Mousepad.

### Native app, second milestone (N2)

N2 added settings, session restore, hot exit, search, quick open and the
command palette. The same benchmark as N1 (same container, no window
manager, warm cache, 5 runs, PSS after 2 s, its own empty
`SARAS_NATIVE_HOME`):

| File | N2 | N1 |
|---|---|---|
| 1 KB | 90 ms, 143 MB | 93 ms, 142 MB |
| 10 MB | 131 ms, 176 MB | 134 ms, 188 MB |
| 100 MB | 92 ms, 142 MB | 91 ms, 139 MB |

- Reading `settings.json` and opening `state.db` happen before the window
  opens; `app-ready` stayed at 8–20 ms.
- A restored session reads only the active tab; the other tabs are read
  when first shown. Restoring 200 tabs moved `first-paint` from about
  90 ms to 107–118 ms, most of it drawing the tab bar.
- Folder search over the small test folder took 1–2 ms; it hasn't been
  measured on a large repository yet.
- Unsaved text is backed up 1.5 s after typing pauses, on a background
  thread, so the copy doesn't block typing.

### Native app, third milestone (N3)

N3 added the terminal, Git and language servers. None of them start with
the app, so start-up is unchanged. Same benchmark as N1 and N2 (no window
manager, warm cache, 5 runs, PSS after 2 s, empty `SARAS_NATIVE_HOME`):

| File | N3 | N2 |
|---|---|---|
| 1 KB | 90 ms, 144 MB | 90 ms, 143 MB |
| 10 MB | 113 ms, 178 MB | 131 ms, 176 MB |
| 100 MB | 85 ms, 143 MB | 92 ms, 142 MB |

The differences are within the run-to-run range (84–126 ms).

- Terminal: `time seq 1 1000000` (6.9 MB of output) took 0.40 s in the
  terminal panel. The VT parser runs on the PTY reader thread; the screen
  redraws at most once per frame, whatever the output rate.
- Git commands run on background threads, so a slow `git status` doesn't
  block typing. Not yet measured on a large repository.
- Language servers: text is sent 300 ms after typing pauses (at once when
  a completion, hover or definition needs it). Completion, hover and Go to
  Definition with pyright on a small file felt immediate; not timed.

### Native app, fourth milestone (N4)

N4 added the AI assistant. Nothing of it runs at start-up: the request
thread (a one-worker tokio runtime for `reqwest`) starts with the first
request, and the key status is read when the panel is first shown. On the
test machine for this milestone, the N3 and N4 builds were measured side
by side (no window manager, warm cache, PSS after 2 s, empty
`SARAS_NATIVE_HOME`); this machine is slower than the one used for N1 to N3:

| File | N4 | N3 (same machine) |
|---|---|---|
| 1 KB | 112 ms, 145 MB | 108 ms, 146 MB |
| 10 MB | 155 ms, 179 MB | 162 ms, 178 MB (9 runs each) |
| 100 MB | 112 ms, 144 MB | 116 ms, 144 MB |

The differences are within the run-to-run range (80–198 ms). The binary
grew from 121 MB to 131 MB (unstripped) with `reqwest`, rustls and the
credential-store client.

- Answers stream into the panel; tokens that arrive together are drawn in
  one frame.
- Building the request copies the attached text once; context items are
  limited to 2 MiB each and the request to 8 MiB (by `saras-ai`).

### Native app, fifth milestone (N5)

N5 added the Markdown preview, native Mermaid and the whiteboard. None of
it runs at start-up: a preview starts when it is opened, and a board is
read when its tab is first shown. Same machine as N4, N4 and N5 builds
side by side (5 runs each, no window manager, warm cache, PSS after 2 s):

| File | N5 | N4 (same machine) |
|---|---|---|
| 1 KB | 107 ms, 138 MB | 126 ms, 134 MB |
| 10 MB | 139 ms, 171 MB | 162 ms, 168 MB |
| 100 MB | 117 ms, 137 MB | 135 ms, 134 MB |

The open times are within the run-to-run range (95–203 ms); memory is
about 3 MB higher. The binary grew by about 1 MB (unstripped).

- The preview parses on a background thread 150 ms after typing pauses.
  A 1 MB Markdown file with 5,617 Mermaid blocks parsed and laid out in
  106 ms (release build); a normal note takes well under 1 ms. The preview
  is a virtual list, so only blocks on screen are built.
- A board opens in the same time as a text file of its size (a 700 KB
  board with 5,000 shapes: first paint at 140 ms). Only shapes in the view
  are drawn, ellipses use as many segments as their size on screen needs,
  and text too small to read is skipped. A full redraw with all 5,000
  shapes on screen cost about 120 ms of CPU on the software renderer
  (about 30 ms at 100 % zoom); idle cost is near zero. Tessellation is not
  cached yet.
- A board edit writes the board's JSON into the tab's text once per
  finished gesture (not on every mouse move).

### Diagrams (Phase 4)

Debug app in the real webview, single runs, wall clock over WebDriver
from the command to the result being on screen. The times include about
300 ms of typing into the command palette and up to 300 ms of the
preview's polling interval.

| Case | Result |
|---|---|
| First Mermaid preview (loading Mermaid, then a 2-node flowchart) | 1.5 s |
| Mermaid preview of a 200-node flowchart (Mermaid already loaded) | 3.0 s |
| Opening a whiteboard with 1,000 rectangles (loading Excalidraw) | 0.85 s |

The AI assistant's latency is dominated by the provider and was not
measured.

## Design choices made for performance

- **One editor view per group.** CodeMirror states are kept per document
  (and per group showing it), and each group's single `EditorView` swaps
  between them. React does not re-render on keystrokes; only the status
  bar store updates, and only when the cursor position actually changes.
- **Off-thread search.** Workspace search walks and matches files in
  parallel on native threads, decides "binary" from the first 8 KB, and
  stops at a result limit (20,000 by default). Find in a file counts at
  most 9,999 matches or for 40 ms, and highlights only visible matches.
- **Cheap outline.** Document symbols are read from the existing syntax
  tree with a 200 ms budget and recomputed 300 ms after typing stops.
- **Lazy diagram libraries.** Mermaid and Excalidraw are separate chunks
  loaded the first time a diagram is shown; Mermaid renders one diagram
  at a time, and Markdown previews cache rendered diagrams by source.
- **Batched streaming.** AI response text is added to the chat at most
  every 40 ms rather than per network chunk.
- **Lazy grammars.** Each language is loaded with dynamic `import()` the
  first time a file of that type opens.
- **Virtualised lists.** The explorer tree, quick open and the palette
  render only visible rows (`VirtualList`).
- **Lazy explorer.** Folders are listed when expanded, never as a full
  recursive scan.
- **Background I/O.** Every file, database and directory operation runs
  on Tokio's blocking pool, never on the main thread or the IPC thread.
- **Debounced watcher.** Filesystem events are batched for 150 ms, and
  noisy paths (`.git/objects`, `.git/logs`, Saras temp files) are
  dropped.
- **Bounded work.** Quick open indexes at most 200,000 files (the UI says
  when the limit was hit). Files over 32 MiB are refused by the standard
  editor instead of freezing it. A large-file mode is planned.
- **SQLite in WAL mode**, with session and recovery writes debounced.
- **Large files** are never loaded whole: a sparse line index is built
  in the background, lines are read on demand, edits are kept as line
  pieces, and saves stream to disk.
- **Workers for heavy JavaScript.** Formatters and minifiers load on
  first use in a worker, and their results are applied as minimal edits
  rather than replacing the document. The regex tester runs in its own
  worker, which is terminated after 2 s.
- **Streaming natively.** Terminal output, search results, LSP messages
  and hashing progress cross IPC through channels in batches, not one
  event per item.
- **Git status** is one `git status --porcelain=v2 -z` call, refreshed
  after file changes (debounced), not polled.

## Not measured yet

Release-build start-up and open times (the tools are in
`scripts/bench/`), typing latency, save time by file size in the standard
editor, memory use with many tabs and groups, quick-open indexing time on large
repositories, completion and language-server latency, terminal
throughput, Git status time on large repositories, and anything on
Windows or in a release build of the app.
