param([int]$IntervalMs = 1500)

$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

# Known boards (drive label -> hardware info)
$KnownBoards = @{
  'NOD_G474RE' = @{ board = 'NUCLEO-G474RE'; mcu = 'STM32G474RE'; core = 'Cortex-M4F 170MHz'; flash = '512 KB'; ram = '128 KB' }
  'NOD_F446RE' = @{ board = 'NUCLEO-F446RE'; mcu = 'STM32F446RE'; core = 'Cortex-M4F 180MHz'; flash = '512 KB'; ram = '128 KB' }
  'NOD_L476RG' = @{ board = 'NUCLEO-L476RG'; mcu = 'STM32L476RG'; core = 'Cortex-M4F 80MHz'; flash = '1 MB'; ram = '128 KB' }
  'NOD_H743ZI' = @{ board = 'NUCLEO-H743ZI'; mcu = 'STM32H743ZI'; core = 'Cortex-M7 480MHz'; flash = '2 MB'; ram = '1 MB' }
}

# Known USB-CAN adapters (VID:PID)
$KnownCan = @{
  '0C72:000C' = @{ vendor = 'PEAK-System'; product = 'PCAN-USB'; confidence = 'exact' }
  '0C72:000D' = @{ vendor = 'PEAK-System'; product = 'PCAN-USB Pro'; confidence = 'exact' }
  '0BFD:*'    = @{ vendor = 'Kvaser'; product = 'Kvaser CAN'; confidence = 'vendor' }
  '0A8D:*'    = @{ vendor = 'Vector Informatik'; product = 'Vector CANcase/VN'; confidence = 'vendor' }
  '1D50:606F' = @{ vendor = 'CANable'; product = 'candleLight/gs_usb'; confidence = 'exact' }
  '1209:2323' = @{ vendor = 'CANable'; product = 'slcan'; confidence = 'exact' }
  '1A86:7523' = @{ vendor = 'WCH'; product = 'CH340 (slcan candidate)'; confidence = 'possible' }
  '0403:6001' = @{ vendor = 'FTDI'; product = 'FT232 (slcan candidate)'; confidence = 'possible' }
  '0483:5740' = @{ vendor = 'STMicro'; product = 'STM32 USB CDC (SLCAN candidate)'; confidence = 'possible' }
}

function Get-RootInstance([string]$id) {
  if (-not $id) { return $null }
  $s = $id -replace '&MI_\d+', ''
  $i = $s.LastIndexOf('\')
  if ($i -gt 0) { return $s.Substring(0, $i) }
  return $s
}

function Get-CanMatch([string]$vid, [string]$dpid, [string]$friendly) {
  if ($vid -and $dpid) {
    $k = $vid + ':' + $dpid
    if ($KnownCan.ContainsKey($k)) { return $KnownCan[$k] }
    $wild = $vid + ':*'
    if ($KnownCan.ContainsKey($wild)) { return $KnownCan[$wild] }
  }
  if ($friendly -match 'CAN|SLCAN|PCAN|candle|gs_usb|Kvaser|Vector') {
    return @{ vendor = 'unknown'; product = $friendly; confidence = 'name-match' }
  }
  return $null
}

function Read-MbedDetails([string]$drive) {
  $f = Join-Path $drive 'DETAILS.TXT'
  if (-not (Test-Path $f)) { return $null }
  $txt = Get-Content $f -TotalCount 20
  $ver = ''
  $bld = ''
  foreach ($line in $txt) {
    if ($line -match '^Version:\s*(.+)$') { $ver = $Matches[1].Trim() }
    if ($line -match '^Build:\s*(.+)$')   { $bld = $Matches[1].Trim() }
  }
  return @{ version = $ver; build = $bld }
}

function Get-Snapshot {
  $ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $all = Get-PnpDevice -PresentOnly

  $usb = @()
  foreach ($d in $all) {
    $iid = "$($d.InstanceId)"
    if ($iid -like 'USB\*' -or $iid -like 'USBSTOR\*' -or "$($d.Class)" -eq 'Ports' -or "$($d.Class)" -eq 'USBDevice') {
      $usb += $d
    }
  }

  # removable volumes (MBED drives)
  $volumes = @()
  foreach ($v in (Get-Volume)) {
    if ("$($v.DriveType)" -ne 'Removable') { continue }
    if (-not $v.DriveLetter) { continue }
    $letter = "$($v.DriveLetter):"
    $vol = [pscustomobject]@{
      drive     = $letter
      label     = "$($v.FileSystemLabel)".Trim()
      fs        = "$($v.FileSystem)"
      sizeBytes = [int64]$v.Size
      freeBytes = [int64]$v.SizeRemaining
      mbed      = (Test-Path (Join-Path $letter 'DETAILS.TXT'))
      firmware  = $null
    }
    if ($vol.mbed) { $vol.firmware = (Read-MbedDetails $letter) }
    $volumes += $vol
  }

  # group USB interfaces by parent device
  $groups = @{}
  foreach ($d in $usb) {
    $iid = "$($d.InstanceId)"
    $vid = $null
    $devPid = $null
    if ($iid -match 'VID_([0-9A-Fa-f]{4})&PID_([0-9A-Fa-f]{4})') {
      $vid = $Matches[1].ToUpper()
      $devPid = $Matches[2].ToUpper()
    }
    $root = Get-RootInstance $iid
    if (-not $root) { $root = $iid }
    if (-not $groups.ContainsKey($root)) {
      $groups[$root] = [pscustomobject]@{
        root       = $root
        vid        = $vid
        pid        = $devPid
        interfaces = New-Object System.Collections.ArrayList
        names      = New-Object System.Collections.ArrayList
      }
    }
    $g = $groups[$root]
    if (-not $g.vid -and $vid) { $g.vid = $vid; $g.pid = $devPid }
    [void]$g.interfaces.Add([pscustomobject]@{
      instanceId = $iid
      class      = "$($d.Class)"
      friendly   = "$($d.FriendlyName)"
      status     = "$($d.Status)"
    })
    if ($d.FriendlyName) { [void]$g.names.Add("$($d.FriendlyName)") }
  }

  $boards = @()
  $can = @()
  $ports = @()

  foreach ($g in $groups.Values) {
    $friendlyAll = ($g.names -join ' | ')
    $com = $null
    foreach ($i in $g.interfaces) {
      if ($i.friendly -match '\((COM\d+)\)') { $com = $Matches[1] }
    }

    # ST-Link / STM32 board
    $isStBoard = $false
    if ($g.vid -eq '0483') {
      if ("$($g.pid)" -match '^(374[0-9A-F]|375[0-9A-F]|5720|5740)$') { $isStBoard = $true }
    }
    if ($isStBoard) {
      $drive = $null
      $firm = $null
      $boardName = $null
      $hw = $null
      foreach ($vol in $volumes) {
        if ($hw) { break }
        if ($vol.mbed) {
          $drive = $vol.drive
          $firm = $vol.firmware
          if ($KnownBoards.ContainsKey($vol.label)) {
            $hw = $KnownBoards[$vol.label]
            $boardName = $hw.board
          } elseif ($vol.label) {
            $boardName = 'MBED (' + $vol.label + ')'
          }
        }
      }
      $isStlink = $false
      if ($friendlyAll -match 'ST-Link|STLINK') { $isStlink = $true }
      $serial = $null
      $rootLeaf = $g.root.Substring($g.root.LastIndexOf('\') + 1)
      if ($rootLeaf) { $serial = $rootLeaf }

      $kind = 'stm32'
      if ($drive) { $kind = 'nucleo-mbed' } elseif ($isStlink) { $kind = 'stlink' }
      $dispName = 'STM32 device'
      if ($boardName) { $dispName = $boardName } elseif ($isStlink) { $dispName = 'ST-LINK' }

      $boards += [pscustomobject]@{
        kind       = $kind
        name       = $dispName
        vid        = $g.vid
        pid        = $g.pid
        serial     = $serial
        drive      = $drive
        com        = $com
        stlink     = $isStlink
        firmware   = $firm
        hw         = $hw
        interfaces = @($g.interfaces)
      }
    }

    # USB-CAN adapter (exclude the ST-Link VCP)
    $cm = Get-CanMatch "$($g.vid)" "$($g.pid)" $friendlyAll
    $isStVcp = ($g.vid -eq '0483' -and $g.pid -eq '374E')
    if ($cm -and -not $isStVcp) {
      $canName = $friendlyAll
      if ($cm.product) { $canName = $cm.product }
      $can += [pscustomobject]@{
        name       = $canName
        vendor     = $cm.vendor
        confidence = $cm.confidence
        vid        = $g.vid
        pid        = $g.pid
        com        = $com
        interfaces = @($g.interfaces)
      }
    }
  }

  # COM ports
  foreach ($c in $all) {
    if ("$($c.Class)" -ne 'Ports') { continue }
    $m = [regex]::Match("$($c.FriendlyName)", '\((COM\d+)\)')
    if ($m.Success) {
      $ports += [pscustomobject]@{
        port       = $m.Groups[1].Value
        friendly   = "$($c.FriendlyName)"
        status     = "$($c.Status)"
        instanceId = "$($c.InstanceId)"
      }
    }
  }

  return [pscustomobject]@{
    ts       = $ts
    host     = $env:COMPUTERNAME
    boards   = @($boards)
    can      = @($can)
    ports    = @($ports | Sort-Object port)
    volumes  = @($volumes)
    usbCount = @($usb).Count
  }
}

while ($true) {
  try {
    $snap = Get-Snapshot
    Write-Output ($snap | ConvertTo-Json -Depth 6 -Compress)
    [Console]::Out.Flush()
  } catch {
    $err = [pscustomobject]@{
      ts    = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
      error = "$($_.Exception.Message)"
    }
    Write-Output ($err | ConvertTo-Json -Compress)
    [Console]::Out.Flush()
  }
  Start-Sleep -Milliseconds $IntervalMs
}
