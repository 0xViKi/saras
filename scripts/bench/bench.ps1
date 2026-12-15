<#
.SYNOPSIS
  Open-time and memory benchmark for text editors on Windows.

.DESCRIPTION
  For every editor and file, starts the editor with the file as its last
  argument, times how long until a visible top-level window whose title
  contains the file name appears, waits -Settle seconds, measures the memory
  of every process the editor started, then stops those processes. Prints a
  Markdown table of medians.

  Only processes this script started are measured or stopped. The editor is
  started with Start-Process -PassThru; the processes counted as its own are
  that process (checked by PID and start time) and its descendants started
  after the launch. Nothing is ever stopped by name or window title, and only
  windows owned by these processes are looked at. An editor that hands the
  file to a copy of itself that was already running is reported and skipped;
  that copy is left alone. Quit running instances, or use the editor's
  new-instance option (Notepad++: -multiInst -nosession; VS Code: start
  Code.exe directly with --new-window and a scratch --user-data-dir).

  Saras: every editor is started with SARAS_PERF set to a scratch file; Saras
  writes its own "files-painted" time there (other editors ignore it). See
  docs/PERFORMANCE.md.

.PARAMETER Editor
  NAME=EXE or NAME=EXE|ARGUMENTS, for example
  "notepad++=C:\Program Files\Notepad++\notepad++.exe|-multiInst -nosession".

.PARAMETER Cold
  Not automated on Windows: empty the standby list (RAMMap, "Empty Standby
  List") or reboot between runs, and use -Warmup 0 -Runs 1.

.EXAMPLE
  .\bench.ps1 -File C:\bench\test-10M.txt `
    -Editor "saras=C:\Program Files\Saras\saras.exe",
            "notepad++=C:\Program Files\Notepad++\notepad++.exe|-multiInst -nosession"
#>
param(
  [Parameter(Mandatory = $true)][string[]]$File,
  [Parameter(Mandatory = $true)][string[]]$Editor,
  [int]$Runs = 10,
  [int]$Warmup = 1,
  [double]$Settle = 3,
  [int]$TimeoutSec = 60,
  [string]$Csv
)
$ErrorActionPreference = "Stop"

Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class SarasBench {
  delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr hwnd);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct PROCESSENTRY32 {
    public uint dwSize; public uint cntUsage; public uint th32ProcessID; public IntPtr th32DefaultHeapID;
    public uint th32ModuleID; public uint cntThreads; public uint th32ParentProcessID; public int pcPriClassBase;
    public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
  }
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", EntryPoint = "Process32FirstW", CharSet = CharSet.Unicode)] static extern bool First(IntPtr snap, ref PROCESSENTRY32 e);
  [DllImport("kernel32.dll", EntryPoint = "Process32NextW", CharSet = CharSet.Unicode)] static extern bool Next(IntPtr snap, ref PROCESSENTRY32 e);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

  static bool StartTime(uint pid, out DateTime t) {
    t = DateTime.MinValue;
    try { using (var p = Process.GetProcessById((int)pid)) { t = p.StartTime; return true; } }
    catch { return false; }
  }

  // The launched process (if it is still the same process: PID and start
  // time) and every descendant started at or after `since`.
  public static uint[] Tree(uint root, DateTime rootStart, DateTime since) {
    var parent = new Dictionary<uint, uint>();
    IntPtr snap = CreateToolhelp32Snapshot(2 /* TH32CS_SNAPPROCESS */, 0);
    if (snap == new IntPtr(-1)) return new uint[0];
    try {
      var e = new PROCESSENTRY32();
      e.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
      if (First(snap, ref e)) { do { parent[e.th32ProcessID] = e.th32ParentProcessID; } while (Next(snap, ref e)); }
    } finally { CloseHandle(snap); }

    var ours = new HashSet<uint>();
    DateTime t;
    bool rootAlive = parent.ContainsKey(root) && StartTime(root, out t) && t == rootStart;
    bool rootReused = parent.ContainsKey(root) && !rootAlive;
    if (rootAlive) ours.Add(root);
    bool added = true;
    while (added) {
      added = false;
      foreach (var kv in parent) {
        if (ours.Contains(kv.Key)) continue;
        bool linked = ours.Contains(kv.Value) || (kv.Value == root && !rootReused);
        if (linked && StartTime(kv.Key, out t) && t >= since) { ours.Add(kv.Key); added = true; }
      }
    }
    var result = new uint[ours.Count];
    ours.CopyTo(result);
    return result;
  }

  // A visible top-level window owned by one of `pids` whose title contains
  // `needle`: returns its PID, or 0.
  public static uint FindWindow(string needle, uint[] pids) {
    var set = new HashSet<uint>(pids);
    uint found = 0;
    EnumWindows(delegate (IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h)) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (!set.Contains(pid)) return true;
      int n = GetWindowTextLength(h);
      if (n == 0) return true;
      var sb = new StringBuilder(n + 1);
      GetWindowText(h, sb, sb.Capacity);
      if (sb.ToString().IndexOf(needle, StringComparison.OrdinalIgnoreCase) >= 0) { found = pid; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@

function Get-Ours($run) {
  if (-not $run) { return @() }
  return [SarasBench]::Tree([uint32]$run.Pid, $run.Start, $run.Since)
}

function Stop-Ours($run) {
  if (-not $run) { return }
  for ($i = 0; $i -lt 50; $i++) {
    $ours = Get-Ours $run
    if ($ours.Count -eq 0) { return }
    foreach ($p in $ours) { Stop-Process -Id $p -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Milliseconds 100
  }
  Write-Warning "some processes of the run could not be stopped"
}

$script:current = $null

# One run. Returns @{ Ok; Open; Saras; Private; WorkingSet; Reason }.
function Invoke-Run([string]$exe, [string]$argList, [string]$path, [bool]$measureMemory) {
  $log = Join-Path $scratch "perf.log"
  Remove-Item -LiteralPath $log -ErrorAction SilentlyContinue
  $name = Split-Path $path -Leaf
  $quoted = '"' + $path + '"'
  $allArgs = if ($argList) { "$argList $quoted" } else { $quoted }
  $env:SARAS_PERF = $log
  $since = (Get-Date).AddMilliseconds(-50)
  $sw = [Diagnostics.Stopwatch]::StartNew()
  try {
    $proc = Start-Process -FilePath $exe -ArgumentList $allArgs -PassThru
  } catch {
    return @{ Ok = $false; Reason = "could not start: $($_.Exception.Message)" }
  } finally {
    Remove-Item Env:SARAS_PERF -ErrorAction SilentlyContinue
  }
  $script:current = @{ Pid = $proc.Id; Start = $proc.StartTime; Since = $since }
  $found = $false
  $ours = @()
  $refresh = -1
  while ($true) {
    if ($sw.ElapsedMilliseconds -ge $refresh) { $ours = Get-Ours $script:current; $refresh = $sw.ElapsedMilliseconds + 50 }
    if ($ours.Count -gt 0 -and [SarasBench]::FindWindow($name, $ours) -ne 0) { $found = $true; break }
    if ($ours.Count -eq 0 -and $sw.ElapsedMilliseconds -gt 1000) {
      Stop-Ours $script:current; $script:current = $null
      return @{ Ok = $false; Reason = "the editor exited without showing the file (did it hand it to a copy that was already running? quit that or use a new-instance option)" }
    }
    if ($sw.Elapsed.TotalSeconds -gt $TimeoutSec) {
      Stop-Ours $script:current; $script:current = $null
      return @{ Ok = $false; Reason = "timeout" }
    }
    Start-Sleep -Milliseconds 5
  }
  $open = $sw.ElapsedMilliseconds
  $priv = $null; $ws = $null
  if ($measureMemory) {
    Start-Sleep -Milliseconds ([int]($Settle * 1000))
    $procs = @(Get-Ours $script:current | ForEach-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
    $priv = [int](($procs | Measure-Object PrivateMemorySize64 -Sum).Sum / 1MB)
    $ws = [int](($procs | Measure-Object WorkingSet64 -Sum).Sum / 1MB)
  }
  $saras = $null
  if (Test-Path -LiteralPath $log) {
    for ($i = 0; $i -lt 50 -and -not (Select-String -LiteralPath $log -Pattern "mark=files-painted" -Quiet); $i++) { Start-Sleep -Milliseconds 100 }
    $m = Select-String -LiteralPath $log -Pattern "mark=files-painted ms=([0-9.]+)" | Select-Object -First 1
    if ($m) { $saras = [int][Math]::Round([double]::Parse($m.Matches[0].Groups[1].Value, [Globalization.CultureInfo]::InvariantCulture)) }
  }
  Stop-Ours $script:current; $script:current = $null
  return @{ Ok = $true; Open = $open; Saras = $saras; Private = $priv; WorkingSet = $ws }
}

function Median($xs) {
  $s = @($xs | Where-Object { $_ -ne $null } | Sort-Object)
  if ($s.Count -eq 0) { return "-" }
  return $s[[int][Math]::Floor(($s.Count - 1) / 2)]
}
function Range($xs) {
  $s = @($xs | Where-Object { $_ -ne $null } | Sort-Object)
  if ($s.Count -eq 0) { return "-" }
  return "$($s[0])-$($s[-1])"
}

$scratch = Join-Path ([IO.Path]::GetTempPath()) ("saras-bench-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $scratch | Out-Null
if ($Csv) { "editor,file,run,open_ms,saras_files_painted_ms,private_mb,working_set_mb" | Set-Content -LiteralPath $Csv -Encoding UTF8 }
$rows = @()
try {
  foreach ($f in $File) {
    $path = (Resolve-Path -LiteralPath $f).Path
    $leaf = Split-Path $path -Leaf
    $size = "{0:N1} MB" -f ((Get-Item -LiteralPath $path).Length / 1MB)
    foreach ($spec in $Editor) {
      $eq = $spec.IndexOf("=")
      if ($eq -lt 1) { throw "editor must be NAME=EXE or NAME=EXE|ARGS: $spec" }
      $ed = $spec.Substring(0, $eq)
      $rest = $spec.Substring($eq + 1).Split("|", 2)
      $exe = $rest[0]
      $argList = if ($rest.Count -gt 1) { $rest[1] } else { "" }
      Write-Host "== $ed, $leaf ($size)"
      for ($i = 1; $i -le $Warmup; $i++) {
        $r = Invoke-Run $exe $argList $path $false
        Write-Host ("   warm-up: " + $(if ($r.Ok) { "$($r.Open) ms" } else { "fail $($r.Reason)" }))
      }
      $opens = @(); $sarases = @(); $privs = @(); $wss = @()
      for ($i = 1; $i -le $Runs; $i++) {
        $r = Invoke-Run $exe $argList $path $true
        if (-not $r.Ok) {
          Write-Host "   run ${i}: fail $($r.Reason)"
          if ($r.Reason -like "*exited without*" -or $r.Reason -like "could not start*") { break }
          continue
        }
        Write-Host "   run ${i}: open $($r.Open) ms, saras $($r.Saras) ms, private $($r.Private) MB, working set $($r.WorkingSet) MB"
        $opens += $r.Open; $sarases += $r.Saras; $privs += $r.Private; $wss += $r.WorkingSet
        if ($Csv) { "$ed,$leaf,$i,$($r.Open),$($r.Saras),$($r.Private),$($r.WorkingSet)" | Add-Content -LiteralPath $Csv -Encoding UTF8 }
        Start-Sleep -Seconds 1
      }
      $rows += "| $ed | $leaf ($size) | $($opens.Count)/$Runs | $(Median $opens) | $(Range $opens) | $(Median $sarases) | $(Median $privs) | $(Median $wss) |"
    }
  }
} finally {
  Stop-Ours $script:current
  Remove-Item -LiteralPath $scratch -Recurse -Force -ErrorAction SilentlyContinue
}

""
"Open time: launch until a visible window titled with the file name (median of runs)."
"Content: Saras's own files-painted mark (SARAS_PERF), where available. Memory after $Settle s, summed over the editor's processes:"
"private bytes, and working set (which counts shared pages once per process)."
""
"| Editor | File | OK runs | Open ms | Range ms | Content ms | Private MB | Working set MB |"
"|---|---|---|---|---|---|---|---|"
$rows
