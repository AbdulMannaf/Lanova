<#
.SYNOPSIS
  Builds the Lanova desktop host for Windows: web UI, desktop GUI, Go binaries.

.DESCRIPTION
  1. web/<theme>/ npm ci + npm run build -> each copied into internal/webui/static/<theme> (embedded)
  2. desktop/gui npm ci + npm run build  -> embedded into the GUI binary by Wails
  3. go test ./...
  4. GUI build      (wails build)        -> lanova.exe            (needs WebView2, preinstalled on Win 10/11)
  5. Headless build (go build -tags headless) -> lanova-headless.exe (server + CLI, no GUI)
  Output: dist/windows/<version>/ plus SHA256SUMS.txt. Installer packaging is added in a later stage.

  Requirements: Go 1.23+, Node.js 20+ with npm, Wails CLI v2
  (go install github.com/wailsapp/wails/v2/cmd/wails@latest).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File desktop\scripts\build.ps1
  powershell -ExecutionPolicy Bypass -File desktop\scripts\build.ps1 -Version 1.0.1 -SkipTests

  -SkipFrontend and -SkipIcons reuse web/<theme>/dist, desktop/gui/dist and the generated icons
  as they are (the root build.ps1 builds them once for every platform).
#>
param(
  [string]$Version = "",
  [switch]$SkipTests,
  [switch]$SkipFrontend,
  [switch]$SkipIcons
)

$ErrorActionPreference = "Stop"
$Desktop = Split-Path -Parent $PSScriptRoot
$Root = Split-Path -Parent $Desktop
if (-not $Version) { $Version = (Get-Content (Join-Path $Desktop "VERSION") -Raw).Trim() }
$Out = Join-Path $Root "dist\windows\$Version"
$env:Path = "C:\Program Files\Go\bin;$env:USERPROFILE\go\bin;$env:Path"

function Step($msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }
function Exec([scriptblock]$cmd) {
  & $cmd
  if ($LASTEXITCODE -ne 0) { throw "Command failed ($LASTEXITCODE): $cmd" }
}
foreach ($tool in "go", "npm", "wails") {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "$tool not found. See desktop/README.md for the build environment." }
}

$commit = (git -C $Root rev-parse --short HEAD 2>$null); if (-not $commit) { $commit = "unknown" }
$date = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
$ldflags = "-s -w -X lanova/desktop/internal/version.Version=$Version -X lanova/desktop/internal/version.Commit=$commit -X lanova/desktop/internal/version.Date=$date"

# Web interface themes: every web/<theme>/ that has a package.json, indigo (the default) first.
$Themes = @(Get-ChildItem (Join-Path $Root "web") -Directory | Where-Object { Test-Path (Join-Path $_.FullName "package.json") } |
  Sort-Object @{ Expression = { $_.Name -ne "indigo" } }, Name | ForEach-Object Name)

if (-not $SkipIcons) {
  Step "Generating icons from branding/icon.svg"
  Push-Location (Join-Path $Root "branding")
  try { Exec { npm ci --no-audit --no-fund }; Exec { node generate.mjs } } finally { Pop-Location }
}

if (-not $SkipFrontend) {
  # Every web/<theme>/ with a package.json, indigo (the default) first.
  foreach ($theme in $Themes) {
    Step "Building web interface theme (web/$theme/)"
    Push-Location (Join-Path $Root "web\$theme")
    try { Exec { npm ci --no-audit --no-fund }; Exec { npm run build } } finally { Pop-Location }
  }

  Step "Building desktop GUI (desktop/gui/)"
  Push-Location (Join-Path $Desktop "gui")
  try { Exec { npm ci --no-audit --no-fund }; Exec { npm run build } } finally { Pop-Location }
}

Step "Embedding the production web interface themes"
$static = Join-Path $Desktop "internal\webui\static"
Get-ChildItem $static -Force | Where-Object Name -ne ".gitkeep" | Remove-Item -Recurse -Force
foreach ($theme in $Themes) {
  $dist = Join-Path $Root "web\$theme\dist"
  if (-not (Test-Path (Join-Path $dist "index.html"))) {
    if ($theme -eq "indigo") { throw "web/indigo/dist/index.html missing" }
    Write-Warning "web/$theme/dist missing; theme not embedded"; continue
  }
  $target = Join-Path $static $theme
  New-Item -ItemType Directory -Force $target | Out-Null
  Copy-Item -Recurse -Force (Join-Path $dist "*") $target
  Get-ChildItem $target -Recurse -Filter *.map | Remove-Item -Force
}

Push-Location $Desktop
try {
  if (-not $SkipTests) { Step "Running tests"; Exec { go test -tags headless ./... } }

  Step "Building GUI binary"
  # -skipbindings: the GUI calls window.go directly; generating bindings would run the app (and open the real database) at build time.
  Exec { wails build -s -m -skipbindings -trimpath -ldflags $ldflags }

  Step "Building headless binary"
  New-Item -ItemType Directory -Force $Out | Out-Null
  Exec { go build -tags headless -trimpath -ldflags $ldflags -o (Join-Path $Out "lanova-headless.exe") . }
  Copy-Item -Force "packaging\bin\lanova.exe" (Join-Path $Out "lanova.exe")
} finally { Pop-Location }

Step "Writing checksums"
$sums = Get-ChildItem $Out -File -Filter *.exe | ForEach-Object { "{0}  {1}" -f (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower(), $_.Name }
$sums | Set-Content -Encoding ascii (Join-Path $Out "SHA256SUMS.txt")

Write-Host "`nDone: $Out" -ForegroundColor Green
Get-ChildItem $Out | Format-Table Name, @{n = "Size (MB)"; e = { [math]::Round($_.Length / 1MB, 1) } } -AutoSize
