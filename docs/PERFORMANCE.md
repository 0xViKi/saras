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

- **One editor view.** CodeMirror states are kept per document, and a
  single `EditorView` swaps between them. React does not re-render on
  keystrokes; only the status bar store updates, and only when the cursor
  position actually changes.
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

Typing latency, open/save time by file size, memory use with many tabs,
quick-open indexing time on large repositories, and release-build
startup on Windows. Benchmarks for these will be added together with the
large-file work in Phase 2.
