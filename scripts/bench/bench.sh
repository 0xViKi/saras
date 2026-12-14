#!/usr/bin/env bash
# Open-time and memory benchmark for text editors on Linux (X11).
#
#   ./bench.sh [options] --file FILE [--file FILE...] --editor 'NAME=COMMAND [ARGS]' [--editor ...]
#
# For every editor and file, starts the editor with the file as its last
# argument, times how long until a visible window whose title contains the
# file name appears, waits --settle seconds, measures the memory of every
# process the editor started, then stops those processes. Prints a
# Markdown table of medians.
#
# Only processes this script started are measured or stopped. Each editor
# is launched as the leader of a new session (setsid); the processes
# counted as its own are that leader, the processes in its session, and
# their descendants, started after the launch. Nothing is ever stopped by
# name or window title, and only windows of these processes are looked
# at. An editor that hands the file to a copy of itself that was already
# running is reported and skipped; that copy is left alone. Quit running
# instances, or use the editor's new-instance option.
#
# Options:
#   --runs N        timed runs per editor and file (default 10)
#   --warmup N      untimed runs first, so files and programs are in the
#                   disk cache (default 1; ignored with --cold)
#   --settle S      seconds to wait after the window appears before
#                   measuring memory (default 3)
#   --timeout S     give up on a run after S seconds (default 60)
#   --cold          drop the page cache before every run (needs passwordless
#                   sudo for `tee /proc/sys/vm/drop_caches`)
#   --csv FILE      also write every run to FILE
#
# Saras: when an editor writes a `SARAS_PERF` log (see docs/PERFORMANCE.md),
# its own "files-painted" time is reported too. Every editor is started
# with SARAS_PERF set to a scratch file; other editors ignore it.
#
# Requires: bash 5, xdotool, procps (ps). Under Wayland only X11/XWayland
# windows are visible to xdotool, so GDK_BACKEND=x11 and QT_QPA_PLATFORM=xcb
# are set for the editors.
#
# Example:
#   ./bench.sh --file ~/bench/test-10M.txt \
#     --editor "saras=$PWD/../../target/release/saras" \
#     --editor "gedit=gedit --new-window" \
#     --editor "kate=kate --new" \
#     --editor "vscode=code --new-window --disable-extensions --user-data-dir /tmp/vscode-bench"
set -uo pipefail

runs=10 warmup=1 settle=3 timeout=60 cold=0 csv=""
files=() editors=()
while (($#)); do
  case $1 in
    --runs) runs=$2; shift 2 ;;
    --warmup) warmup=$2; shift 2 ;;
    --settle) settle=$2; shift 2 ;;
    --timeout) timeout=$2; shift 2 ;;
    --cold) cold=1; shift ;;
    --csv) csv=$2; shift 2 ;;
    --file) files+=("$(realpath "$2")"); shift 2 ;;
    --editor) editors+=("$2"); shift 2 ;;
    -h|--help) sed -n '2,/^set -uo/p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
done
((${#files[@]} && ${#editors[@]})) || { echo "need at least one --file and one --editor (see --help)" >&2; exit 2; }
command -v xdotool >/dev/null || { echo "xdotool is required" >&2; exit 2; }
[[ -n ${DISPLAY:-} ]] || { echo "DISPLAY is not set: run inside an X11 or XWayland session" >&2; exit 2; }
((BASH_VERSINFO[0] >= 5)) || { echo "bash 5 is required" >&2; exit 2; }
for f in "${files[@]}"; do [[ -f $f ]] || { echo "no such file: $f" >&2; exit 2; }; done
if [[ ${XDG_SESSION_TYPE:-} == wayland ]]; then export GDK_BACKEND=x11 QT_QPA_PLATFORM=xcb; fi
((cold)) && warmup=0

scratch=$(mktemp -d)
trap 'stop_ours; rm -rf -- "$scratch"' EXIT
trap 'exit 130' INT TERM
[[ -n $csv ]] && echo "editor,file,run,open_ms,saras_files_painted_ms,memory_mb" > "$csv"

leader="" launcher="" launched=0   # the running editor's session leader, its launching job, launch time (µs)

now() { echo "${EPOCHREALTIME/[.,]/}"; }          # microseconds
elapsed_s() { local t=${EPOCHREALTIME/[.,]/}; echo $(( (t - launched) / 1000000 + 1 )); }

# PIDs this script started for the current run: the leader, processes in
# its session, and descendants of either, younger than the launch.
our_pids() {
  [[ -n $leader ]] || return 0
  ps -eo pid=,ppid=,sid=,etimes= | awk -v L="$leader" -v max="$(elapsed_s)" '
    $4 <= max { ppid[$1] = $2; if ($1 == L || $3 == L) ours[$1] = 1 }
    END {
      do { added = 0; for (p in ppid) if (!(p in ours) && (ppid[p] in ours)) { ours[p] = 1; added = 1 } } while (added)
      for (p in ours) print p
    }'
}

stop_ours() {
  [[ -n $leader ]] || return 0
  local pids i
  for i in 1 2 3; do
    mapfile -t pids < <(our_pids)
    ((${#pids[@]})) || break
    kill -TERM "${pids[@]}" 2>/dev/null
    for _ in $(seq 30); do
      mapfile -t pids < <(our_pids)
      ((${#pids[@]})) || break 2
      sleep 0.1
    done
  done
  mapfile -t pids < <(our_pids)
  ((${#pids[@]})) && kill -KILL "${pids[@]}" 2>/dev/null
  # Some editors crash on SIGTERM; that is not a benchmark result, so the
  # shell's report of it is silenced.
  [[ -n ${launcher:-} ]] && { wait "$launcher"; } 2>/dev/null
  leader="" launcher=""
}

# Proportional set size (shared pages split between sharers), in MB.
memory_mb() {
  local total=0 p kb
  for p in $(our_pids); do
    kb=$(awk '/^Pss:/ {print $2; exit}' "/proc/$p/smaps_rollup" 2>/dev/null) || kb=""
    [[ -n $kb ]] || kb=$(ps -o rss= -p "$p" 2>/dev/null | tr -d ' ')
    total=$((total + ${kb:-0}))
  done
  echo $((total / 1024))
}

# One run, in this shell (so an interrupt still stops what it started).
# Sets RESULT to "open_ms saras_ms memory_mb" or "fail REASON".
run_once() {
  local cmd=$1 file=$2 measure_memory=$3 log="$scratch/perf.log" parts name start found=0
  read -ra parts <<<"$cmd"
  name=$(basename "$file")
  rm -f -- "$log"
  if ((cold)); then
    sync
    echo 3 | sudo -n tee /proc/sys/vm/drop_caches >/dev/null || { RESULT="fail --cold needs passwordless sudo"; return; }
  fi
  start=$(now)
  launched=$start
  # The wrapper records its PID after setsid (it is then the session leader)
  # and execs the editor, so that PID is the editor's, whether or not
  # setsid had to fork.
  rm -f -- "$scratch/leader"
  SARAS_PERF=$log setsid sh -c 'echo $$ > "$0"; exec "$@"' "$scratch/leader" "${parts[@]}" "$file" </dev/null >/dev/null 2>&1 &
  launcher=$!
  for _ in $(seq 500); do [[ -s $scratch/leader ]] && break; sleep 0.002; done
  leader=$(<"$scratch/leader") || { RESULT="fail could not start: ${parts[0]}"; leader=""; return; }
  # Poll the visible windows of our processes (the set is refreshed every
  # 50 ms) for a title containing the file name. Matching is done here,
  # not by xdotool's --name regex, which misses some UTF-8 titles.
  local deadline=$((start + timeout * 1000000)) refresh=0 t p win title pids=()
  while :; do
    t=$(now)
    if ((t >= refresh)); then mapfile -t pids < <(our_pids); refresh=$((t + 50000)); fi
    for p in "${pids[@]}"; do
      # --all: the window must match the PID *and* the (any) class; without
      # it xdotool ORs the conditions. The PID is checked again regardless.
      for win in $(xdotool search --all --onlyvisible --pid "$p" --class '.*' 2>/dev/null); do
        [[ $(xdotool getwindowpid "$win" 2>/dev/null) == "$p" ]] || continue
        title=$(xdotool getwindowname "$win" 2>/dev/null)
        [[ $title == *"$name"* ]] && { found=1; break 2; }
      done
    done
    ((found)) && break
    if ((${#pids[@]} == 0 && t - start > 1000000)); then
      stop_ours
      RESULT="fail the editor exited without showing the file (did it hand it to a copy that was already running? quit that or use a new-instance option)"
      return
    fi
    ((t > deadline)) && { stop_ours; RESULT="fail timeout"; return; }
    sleep 0.005
  done
  local open_ms=$(( (t - start) / 1000 )) saras_ms=- mem=-
  if ((measure_memory)); then
    sleep "$settle"
    mem=$(memory_mb)
  fi
  if [[ -f $log ]]; then
    for _ in $(seq 50); do grep -q "mark=files-painted" "$log" && break; sleep 0.1; done
    saras_ms=$(awk '/mark=files-painted/ { sub("ms=", "", $4); print int($4 + 0.5); exit }' "$log")
    [[ -n $saras_ms ]] || saras_ms=-
  fi
  stop_ours
  RESULT="$open_ms $saras_ms $mem"
}

median() { sort -n | awk 'NF {a[++n]=$1} END { if (n) print a[int((n+1)/2)]; else print "-" }'; }
minmax() { sort -n | awk 'NF { if (!n++) lo=$1; hi=$1 } END { if (n) print lo "–" hi; else print "-" }'; }

rows=()
for file in "${files[@]}"; do
  size=$(du -h --apparent-size "$file" | cut -f1)
  for spec in "${editors[@]}"; do
    ed=${spec%%=*} cmd=${spec#*=}
    echo "== $ed, $(basename "$file") ($size)" >&2
    for ((i = 1; i <= warmup; i++)); do
      run_once "$cmd" "$file" 0; r=$RESULT; echo "   warm-up: $r" >&2
    done
    opens=() sarases=() mems=() fails=0
    for ((i = 1; i <= runs; i++)); do
      run_once "$cmd" "$file" 1; r=$RESULT
      echo "   run $i: $r" >&2
      if [[ $r == fail* ]]; then
        fails=$((fails + 1))
        [[ $r == *"exited without"* ]] && break
        continue
      fi
      read -r o s m <<<"$r"
      opens+=("$o"); [[ $s != - ]] && sarases+=("$s"); mems+=("$m")
      [[ -n $csv ]] && echo "$ed,$(basename "$file"),$i,$o,$s,$m" >> "$csv"
      sleep 1
    done
    rows+=("| $ed | $(basename "$file") ($size) | ${#opens[@]}/$runs | $(printf '%s\n' "${opens[@]}" | median) | $(printf '%s\n' "${opens[@]}" | minmax) | $(printf '%s\n' "${sarases[@]}" | median) | $(printf '%s\n' "${mems[@]}" | median) |")
  done
done

echo
echo "Open time: launch until a visible window titled with the file name ($([[ $cold == 1 ]] && echo cold cache || echo warm cache), median of runs)."
echo "Content: Saras's own files-painted mark (SARAS_PERF), where available. Memory: total PSS of the editor's processes after ${settle}s."
echo
echo "| Editor | File | OK runs | Open ms | Range ms | Content ms | Memory MB |"
echo "|---|---|---|---|---|---|---|"
printf '%s\n' "${rows[@]}"
