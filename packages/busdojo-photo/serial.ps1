# BusDojo: NUCLEO serial bridge (used by plugin.js)
#
#   powershell -File serial.ps1 -PortName COM3 -Baud 115200
#
# stdout: one JSON object per line
#   {"ts":..., "event":"open",  "port":"COM3"}
#   {"ts":..., "event":"line",  "line":"tick 12 ..."}
#   {"ts":..., "event":"error", "message":"..."}
# stdin : one firmware command per line (e.g. "env bench", "can send 7E8 02 41 0C").
#         Lines are written to the port as-is (CR LF appended).
#         When stdin is closed (Node-RED stopped), this script exits.
#
# Keep this file ASCII only (Windows PowerShell 5.1 misreads UTF-8 without BOM).
param(
  [string]$PortName = "COM3",
  [int]$Baud = 115200,
  [int]$ParentPid = 0
)

$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

function Emit($obj) {
  Write-Output ($obj | ConvertTo-Json -Compress)
  [Console]::Out.Flush()
}
function Now() { [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }

# Read stdin asynchronously (StreamReader over the raw stream; Console.In would block).
$stdinReader = New-Object System.IO.StreamReader([Console]::OpenStandardInput())
$readTask = $stdinReader.ReadLineAsync()
$pending = New-Object System.Collections.Generic.Queue[string]

# Exit when the parent (Node-RED) is gone, even if stdin did not close (checked about once a second).
$script:lastParentCheck = 0
function Check-Parent() {
  if ($ParentPid -le 0) { return }
  $n = Now
  if (($n - $script:lastParentCheck) -lt 1000) { return }
  $script:lastParentCheck = $n
  if (-not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { exit 0 }
}

function Pump-Stdin() {
  Check-Parent
  while ($script:readTask.IsCompleted) {
    $l = $null
    try { $l = $script:readTask.Result } catch { $l = $null }
    if ($l -eq $null) { exit 0 }   # stdin closed: parent is gone
    $c = $l.Trim()
    if ($c) { $script:pending.Enqueue($c) }
    $script:readTask = $script:stdinReader.ReadLineAsync()
  }
}

while ($true) {
  $sp = $null
  try {
    $sp = New-Object System.IO.Ports.SerialPort $PortName, $Baud, "None", 8, "One"
    $sp.ReadTimeout = 500
    $sp.WriteTimeout = 500
    $sp.Open()
    Emit @{ ts = (Now); event = "open"; port = $PortName }

    # Right after opening, the ST-Link VCP may drop a few bytes: wait 300 ms before writing.
    $openedAt = Now
    $buf = ""
    while ($true) {
      Pump-Stdin
      try {
        $chunk = $sp.ReadExisting()
        if ($chunk) { $buf += $chunk }
      } catch { }

      if (((Now) - $openedAt) -ge 300) {
        while ($pending.Count -gt 0) {
          $cmd = $pending.Dequeue()
          $sp.Write($cmd + [char]13 + [char]10)
        }
        $sp.BaseStream.Flush()
      }

      while ($buf.Contains("`n")) {
        $i = $buf.IndexOf("`n")
        $line = $buf.Substring(0, $i).TrimEnd("`r")
        $buf = $buf.Substring($i + 1)
        if ($line) {
          Emit @{ ts = (Now); event = "line"; line = $line }
        }
      }

      if (-not $sp.IsOpen) { break }
      Start-Sleep -Milliseconds 5
    }
  } catch {
    Emit @{ ts = (Now); event = "error"; message = "$($_.Exception.Message)" }
  } finally {
    if ($sp) {
      try { if ($sp.IsOpen) { $sp.Close() } } catch {}
      try { $sp.Dispose() } catch {}
    }
  }
  # Port closed or failed: keep draining stdin while waiting, then retry.
  # Commands that arrive while the port is closed are dropped (do not send stale frames later).
  for ($k = 0; $k -lt 30; $k++) { Pump-Stdin; $pending.Clear(); Start-Sleep -Milliseconds 50 }
}
