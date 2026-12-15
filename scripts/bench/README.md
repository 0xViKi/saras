# Editor benchmarks

These scripts compare how fast Saras and other editors open a file, and
how much memory they use with it open. They measure installed programs
on your own machine. Nothing here runs in CI.

| File | Platform | What it does |
|---|---|---|
| `make-files.py` | any (Python 3) | Writes `test-1K.txt` … `test-1G.txt` |
| `make-files.ps1` | Windows | The same files, without Python |
| `bench.sh` | Linux (X11 or XWayland) | Open time and memory for each editor and file |
| `bench.ps1` | Windows | The same |

## What is measured

- **Open (ms)**: time from starting the editor, with the file as its last
  argument, until a visible window whose title contains the file name
  appears. This can be slightly earlier than the text being drawn.
- **Content (ms)**: Saras's own `files-painted` mark from its
  `SARAS_PERF` log (see `docs/PERFORMANCE.md`), measured from `main`. It
  is filled in for Saras only.
- **Memory (MB)**: summed over all of the editor's processes, `--settle`
  seconds after the window appeared. Linux reports PSS, which splits
  shared pages between processes. Windows reports private bytes and
  working set. Saras counts its WebKit or WebView2 helper processes, and
  VS Code counts its helpers.

Each editor and file gets `--warmup` untimed runs and then `--runs` timed
runs. The table shows medians and the min–max range.

## Which processes are touched

The scripts only measure and stop processes that they started, tracked by
PID:

- `bench.sh` starts each editor as the leader of a new session and
  records its PID. Its processes are that PID, the other processes in its
  session, and their descendants, started after the launch.
- `bench.ps1` records the PID and start time from `Start-Process`. Its
  processes are that process and its descendants started after the launch.

Only windows owned by these processes are checked for the title, and
only these processes are stopped at the end of a run or on Ctrl+C.
Nothing is stopped by process name or window title, so your other editor
windows are safe.

Some editors pass the file to a copy that is already running and exit.
The script reports that run as failed and leaves the running copy alone.
To avoid it, quit the editor first or use its new-instance option.

## Fair comparisons

- Benchmark a **release** build of Saras: `cd apps/desktop && pnpm tauri
  build`. The binary is `target/release/saras`, or install the Windows
  installer from `target/release/bundle/`.
- Use the same machine, power plan, window size and files. Close other
  programs.
- Start every editor fresh, without restoring a previous session:

  | Editor | Suggested command |
  |---|---|
  | Saras | `saras` (the session is restored, so close all tabs before benchmarking) |
  | VS Code | `code --new-window --disable-extensions --user-data-dir <scratch dir>` (on Windows, run `Code.exe` directly) |
  | Sublime Text | `subl --new-window` |
  | Notepad++ | `notepad++.exe` with `-multiInst -nosession` |
  | gedit | `gedit --new-window` |
  | Kate | `kate --new` |

- Editors switch to a different mode for large files at different sizes,
  for example Saras's large-file mode above 32 MiB. Compare like with
  like, and note the mode in your results.
- Warm runs (the default) are what users feel day to day. For cold runs:
  - Linux: use `bench.sh --cold`. It needs passwordless `sudo` to drop the
    page cache.
  - Windows: empty the standby list with RAMMap or reboot, then run
    `-Warmup 0 -Runs 1`.

## Linux

You need `xdotool`, bash 5 and an X11 session. Under Wayland, the script
sets `GDK_BACKEND=x11` and `QT_QPA_PLATFORM=xcb` so editors use XWayland.

```bash
python3 scripts/bench/make-files.py ~/bench --sizes 1K,1M,10M,100M
```

```bash
scripts/bench/bench.sh --runs 10 --csv results.csv \
  --file ~/bench/test-1M.txt --file ~/bench/test-100M.txt \
  --editor "saras=$PWD/target/release/saras" \
  --editor "gedit=gedit --new-window" \
  --editor "kate=kate --new"
```

`bench.sh --help` lists every option.

## Windows

```powershell
.\scripts\bench\make-files.ps1 -Dir C:\bench -Sizes 1K,1M,10M,100M
```

```powershell
.\scripts\bench\bench.ps1 -Runs 10 -Csv results.csv `
  -File C:\bench\test-1M.txt, C:\bench\test-100M.txt `
  -Editor "saras=C:\Program Files\Saras\saras.exe",
          "notepad++=C:\Program Files\Notepad++\notepad++.exe|-multiInst -nosession"
```

Each `-Editor` is `NAME=EXE`, or `NAME=EXE|ARGUMENTS`. On Windows 11,
`C:\Windows\System32\notepad.exe` only starts the Notepad app and exits,
so its runs are reported as failed. Benchmarking that Notepad would need
a different method, such as screen recording. If scripts are
blocked, run `powershell -ExecutionPolicy Bypass -File .\scripts\bench\bench.ps1 …`.

`bench.ps1` has been parsed and its helper compiled with PowerShell 7 on
Linux, but it has not yet been run on Windows.
