<#
.SYNOPSIS
  Write the benchmark text files test-1K.txt ... test-1G.txt (Windows).
.DESCRIPTION
  Same content as make-files.py: plain ASCII, LF line endings, 56-byte
  lines, NEEDLE on the last line. Files that already have the right size
  are kept.
.EXAMPLE
  .\make-files.ps1 -Dir C:\bench -Sizes 1K,1M,10M,100M
#>
param(
  [string]$Dir = ".",
  [string[]]$Sizes = @("1K", "1M", "10M", "100M", "1G")
)
$ErrorActionPreference = "Stop"
$line = [Text.Encoding]::ASCII.GetBytes("The quick brown fox jumps over the lazy dog 0123456789`n")
$last = [Text.Encoding]::ASCII.GetBytes("NEEDLE is on the last line of this benchmark file.....`n")
$units = @{ K = 1KB; M = 1MB; G = 1GB }
New-Item -ItemType Directory -Force -Path $Dir | Out-Null
$chunk = New-Object byte[] ($line.Length * 16384)
for ($i = 0; $i -lt 16384; $i++) { [Array]::Copy($line, 0, $chunk, $i * $line.Length, $line.Length) }

foreach ($label in $Sizes) {
  $size = [int64]$label.Substring(0, $label.Length - 1) * $units[$label.Substring($label.Length - 1).ToUpper()]
  $lines = [Math]::Max([int64][Math]::Floor($size / $line.Length), 1)
  $path = Join-Path (Resolve-Path $Dir) "test-$label.txt"
  if ((Test-Path $path) -and (Get-Item $path).Length -eq $lines * $line.Length) { "$path (kept)"; continue }
  $f = [IO.File]::Create($path)
  try {
    $remaining = $lines - 1
    while ($remaining -gt 0) {
      $n = [Math]::Min($remaining, 16384)
      $f.Write($chunk, 0, $n * $line.Length)
      $remaining -= $n
    }
    $f.Write($last, 0, $last.Length)
  } finally { $f.Close() }
  $path
}
