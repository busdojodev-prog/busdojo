param(
  [switch]$Flash,
  [switch]$Release,
  [string]$Port = "swd"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$tool = Join-Path (Split-Path -Parent $root) "toolchain"
$gcc  = Join-Path $tool "gcc\bin\arm-none-eabi-gcc.exe"
$objc = Join-Path $tool "gcc\bin\arm-none-eabi-objcopy.exe"
$sz   = Join-Path $tool "gcc\bin\arm-none-eabi-size.exe"
$ocd  = Join-Path $tool "openocd\bin\openocd.exe"

if (-not (Test-Path $gcc)) { throw "arm-none-eabi-gcc が見つからない: $gcc" }

$out = Join-Path $root "build"
New-Item -ItemType Directory -Force -Path $out | Out-Null

$cflags = @(
  "-mcpu=cortex-m4", "-mthumb", "-mfpu=fpv4-sp-d16", "-mfloat-abi=hard",
  "-O2", "-g3", "-Wall", "-ffunction-sections", "-fdata-sections",
  "-fno-common", "-std=gnu11",
  "-DSTM32G474xx",
  "-I", (Join-Path $root "cmsis"), "-I", (Join-Path $root "src")
)
$ldflags = @(
  "-mcpu=cortex-m4", "-mthumb", "-mfpu=fpv4-sp-d16", "-mfloat-abi=hard",
  "-T", (Join-Path $root "ld\stm32g474re.ld"),
  "-Wl,--gc-sections", "-Wl,-Map=$out\busdojo.map",
  "--specs=nano.specs", "--specs=nosys.specs"
)

$srcs = @(
  (Join-Path $root "src\main.c"),
  (Join-Path $root "src\system_stm32g4xx.c"),
  (Join-Path $root "src\startup_stm32g474xx.s")
)

$elf = Join-Path $out "busdojo.elf"
Write-Host "[build] compiling..."
& $gcc @cflags @srcs @ldflags -o $elf
if ($LASTEXITCODE -ne 0) { throw "compile failed" }

& $objc -O binary $elf (Join-Path $out "busdojo.bin")
& $objc -O ihex   $elf (Join-Path $out "busdojo.hex")
& $sz $elf

# -Release: make the release firmware (release/busdojo-<version>.bin and latest.json).
# Users who download BusDojo from GitHub flash it by copying to the NUCLEO USB drive (no toolchain needed).
if ($Release) {
  $src = Get-Content (Join-Path $root "src\main.c") -Raw
  if ($src -notmatch '#define FW_VERSION "([0-9.]+)"') { throw "FW_VERSION not found in main.c" }
  $ver = $Matches[1]
  $rel = Join-Path $root "release"
  New-Item -ItemType Directory -Force -Path $rel | Out-Null
  $name = "busdojo-$ver.bin"
  Copy-Item (Join-Path $out "busdojo.bin") (Join-Path $rel $name) -Force
  $bytes = (Get-Item (Join-Path $rel $name)).Length
  $sha = (Get-FileHash (Join-Path $rel $name) -Algorithm SHA256).Hash.ToLower()
  $json = "{`n  ""version"": ""$ver"",`n  ""file"": ""$name"",`n  ""board"": ""NUCLEO-G474RE"",`n  ""bytes"": $bytes,`n  ""sha256"": ""$sha""`n}`n"
  [System.IO.File]::WriteAllText((Join-Path $rel "latest.json"), $json, (New-Object System.Text.UTF8Encoding $false))
  Write-Host "[release] wrote $name ($bytes bytes) and latest.json"
}

if ($Flash) {
  if (-not (Test-Path $ocd)) { throw "openocd が見つからない: $ocd" }
  $scripts = Join-Path $tool "openocd\openocd\scripts"
  $bin = (Join-Path $out "busdojo.bin") -replace '\\', '/'
  $scriptsFwd = $scripts -replace '\\', '/'
  Write-Host "[flash] writing $bin ..."
  & $ocd -s $scriptsFwd -f interface/stlink.cfg -f target/stm32g4x.cfg `
    -c "program `"$bin`" 0x08000000 verify reset exit"
  if ($LASTEXITCODE -ne 0) { throw "flash failed" }
  Write-Host "[flash] done"
}
