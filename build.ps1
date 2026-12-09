<#
.SYNOPSIS
  Builds Lanova for several platforms in one run, building the shared parts only once.

.DESCRIPTION
  Shared parts, built once:
    1. Icons from branding/icon.svg
    2. Every web interface theme (web/<theme>/dist, indigo first): served by every host
    3. The desktop GUI frontend (desktop/gui/dist): used by the Windows and Linux GUI builds
  Then each target reuses that output:
    windows  desktop/scripts/build.ps1 -SkipFrontend -SkipIcons       -> dist/windows/<version>/
    linux    desktop/scripts/build.sh  --skip-frontend --skip-icons   -> dist/linux/<version>/
             On Windows this runs in WSL (-WslDistro) on a copy of the checkout kept in
             ~/lanova-build, then copies the binaries back. Before building it sources
             ~/.lanova-build-env in WSL if that file exists (use it to put go and wails on PATH).
             The Linux GUI binary needs the WebKitGTK headers in WSL; -LinuxHeadlessOnly skips it.
    android  android/scripts/build.ps1 -SkipWeb -SkipIcons            -> dist/android/<version>/

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File build.ps1
  powershell -ExecutionPolicy Bypass -File build.ps1 -Targets windows,android -SkipTests
#>
param(
  [string[]]$Targets = @("windows", "linux", "android"),
  [switch]$SkipTests,
  [switch]$SkipShared,
  [switch]$AndroidDebug,
  [switch]$LinuxHeadlessOnly,
  [switch]$NoArm64,
  [string]$WslDistro = "Ubuntu"
)

$ErrorActionPreference = "Stop"
$Root = $PSScriptRoot
$started = Get-Date
# "-Targets a,b" arrives as one string when the script runs with -File.
$Targets = @($Targets | ForEach-Object { $_ -split "," } | ForEach-Object { $_.Trim().ToLower() } | Where-Object { $_ })
foreach ($t in $Targets) { if ($t -notin "windows", "linux", "android") { throw "Unknown target '$t' (windows, linux, android)" } }

function Step($msg) { Write-Host "`n=== $msg ===" -ForegroundColor Magenta }
function Exec([scriptblock]$cmd) {
  & $cmd
  if ($LASTEXITCODE -ne 0) { throw "Command failed ($LASTEXITCODE): $cmd" }
}
function Build-Npm($dir) {
  Push-Location $dir
  try { Exec { npm ci --no-audit --no-fund }; Exec { npm run build } } finally { Pop-Location }
}

$desktopTarget = ($Targets -contains "windows") -or ($Targets -contains "linux")

if (-not $SkipShared) {
  Step "Shared: icons"
  Push-Location (Join-Path $Root "branding")
  try { Exec { npm ci --no-audit --no-fund }; Exec { node generate.mjs } } finally { Pop-Location }

  $themes = @(Get-ChildItem (Join-Path $Root "web") -Directory | Where-Object { Test-Path (Join-Path $_.FullName "package.json") } |
    Sort-Object @{ Expression = { $_.Name -ne "indigo" } }, Name | ForEach-Object Name)
  foreach ($theme in $themes) {
    Step "Shared: web interface theme web/$theme/"
    Build-Npm (Join-Path $Root "web\$theme")
  }

  if ($desktopTarget) {
    Step "Shared: desktop GUI frontend (desktop/gui/)"
    Build-Npm (Join-Path $Root "desktop\gui")
  }
}
if (-not (Test-Path (Join-Path $Root "web\indigo\dist\index.html"))) { throw "web/indigo/dist/index.html missing; run without -SkipShared" }

$results = @()
foreach ($target in $Targets) {
  switch ($target) {
    "windows" {
      Step "Target: Windows"
      $a = @{ SkipFrontend = $true; SkipIcons = $true; SkipTests = [bool]$SkipTests }
      & (Join-Path $Root "desktop\scripts\build.ps1") @a
      $results += "windows  dist\windows"
    }
    "linux" {
      Step "Target: Linux (WSL $WslDistro)"
      if (-not (Get-Command wsl.exe -ErrorAction SilentlyContinue)) { throw "WSL is required for the Linux target on Windows" }
      $src = (& wsl.exe -d $WslDistro -- wslpath -a ($Root -replace '\\', '/')).Trim()
      $flags = "--skip-frontend --skip-icons"
      if ($SkipTests) { $flags += " --skip-tests" }
      if ($LinuxHeadlessOnly) { $flags += " --headless-only" }
      if (-not $NoArm64) { $flags += " --arm64" }
      # Build on a Linux filesystem copy: faster than /mnt, and Linux and Windows builds never share files.
      # The prebuilt web/*/dist and desktop/gui/dist are copied along; only the top-level dist/ is left out.
      $script = @"
set -euo pipefail
[ -f ~/.lanova-build-env ] && . ~/.lanova-build-env
export PATH="`$PATH:`$HOME/go/bin:/usr/local/go/bin"
SRC='$src'; B=~/lanova-build
mkdir -p "`$B" && cd "`$B"
rsync -a --delete --exclude node_modules --exclude .git --exclude /dist --exclude desktop/internal/webui/static \
  --exclude desktop/build/bin --exclude android/.gradle --exclude 'android/**/build' "`$SRC/" ./
find . -name '*.sh' -not -path '*/node_modules/*' -exec sed -i 's/\r`$//' {} +
desktop/scripts/build.sh $flags
V=`$(tr -d '[:space:]' < desktop/VERSION)
mkdir -p "`$SRC/dist/linux/`$V"
cp -f dist/linux/`$V/* "`$SRC/dist/linux/`$V/"
"@
      $tmp = Join-Path ([IO.Path]::GetTempPath()) "lanova-linux-build.sh"
      [IO.File]::WriteAllText($tmp, ($script -replace "`r", ""))
      $tmpWsl = (& wsl.exe -d $WslDistro -- wslpath -a ($tmp -replace '\\', '/')).Trim()
      try {
        & wsl.exe -d $WslDistro -- bash $tmpWsl
        if ($LASTEXITCODE -ne 0) { throw "Linux build failed ($LASTEXITCODE)" }
      } finally { Remove-Item $tmp -ErrorAction SilentlyContinue }
      $results += "linux    dist\linux"
    }
    "android" {
      Step "Target: Android"
      $a = @{ SkipWeb = $true; SkipIcons = $true; Debug = [bool]$AndroidDebug }
      & (Join-Path $Root "android\scripts\build.ps1") @a
      $results += "android  dist\android"
    }
  }
}

Write-Host "`nAll targets built in $([int]((Get-Date) - $started).TotalMinutes) min:" -ForegroundColor Green
$results | ForEach-Object { Write-Host "  $_" }
