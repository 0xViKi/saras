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

## Not measured yet

Typing latency, open/save time by file size, memory use with many tabs
and groups, quick-open indexing time on large repositories, completion
latency, and release-build startup on Windows. Benchmarks for these will
be added together with the large-file work in Phase 3.
