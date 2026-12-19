<#
  Lanova Android host — repeatable release build.

  1. Verifies translations and builds every web theme (web/<theme>/dist, indigo first).
  2. Regenerates icons from branding/icon.svg.
  3. Builds APK + AAB for both flavors (play, full).
  4. Moves the output to dist/android/<version>/ (no copy is left under android/).

  Usage:  android\scripts\build.ps1 [-Debug] [-SkipWeb] [-SkipIcons]
  -SkipWeb / -SkipIcons reuse web/<theme>/dist and the generated icons (the root build.ps1 builds them once).
  Requires JDK 17+, the Android SDK (ANDROID_HOME or android\local.properties) and Node.js.
  Release builds are signed only when android\keystore.properties exists (see keystore.properties.example).
#>
param([switch]$Debug, [switch]$SkipWeb, [switch]$SkipIcons)
$ErrorActionPreference = 'Stop'

$android = Split-Path -Parent $PSScriptRoot
$root = Split-Path -Parent $android
$version = (Get-Content (Join-Path $android 'VERSION') -Raw).Trim()

function Invoke-Step([string]$name, [scriptblock]$block) {
  Write-Host "==> $name"
  & $block
  if ($LASTEXITCODE -ne 0) { throw "$name failed (exit $LASTEXITCODE)" }
}

# Every web theme with a package.json, indigo (the default) first.
$themes = @('indigo') + @(Get-ChildItem (Join-Path $root 'web') -Directory |
  Where-Object { $_.Name -ne 'indigo' -and (Test-Path (Join-Path $_.FullName 'package.json')) } |
  Sort-Object Name | ForEach-Object { $_.Name })
if ($SkipWeb) { $themes = @() }
foreach ($t in $themes) {
  Push-Location (Join-Path $root "web\$t")
  try {
    Invoke-Step "npm ci (web/$t)" { npm ci }
    Invoke-Step "Build web theme $t" { npm run build }
  } finally { Pop-Location }
}

if (-not $SkipIcons) {
Push-Location (Join-Path $root 'branding')
try {
  if (-not (Test-Path node_modules)) { Invoke-Step 'npm ci (branding)' { npm ci } }
  Invoke-Step 'Generate icons' { node generate.mjs }
} finally { Pop-Location }
}

Push-Location $android
try {
  if ($Debug) {
    Invoke-Step 'Gradle assembleDebug' { .\gradlew.bat --no-daemon assembleDebug }
    $outputs = Get-ChildItem app\build\outputs\apk -Recurse -Filter *debug*.apk
  } else {
    $localSigned = -not (Test-Path keystore.properties)
    if ($localSigned) { Write-Warning 'keystore.properties missing: release output is signed with the local debug key (installable for testing, not for publishing).' }
    Invoke-Step 'Gradle assembleRelease bundleRelease' { .\gradlew.bat --no-daemon assembleRelease bundleRelease }
    $outputs = @(Get-ChildItem app\build\outputs\apk -Recurse -Filter *release*.apk) + @(Get-ChildItem app\build\outputs\bundle -Recurse -Filter *release*.aab)
  }
} finally { Pop-Location }

$dest = Join-Path $root "dist\android\$version"
New-Item -ItemType Directory -Force $dest | Out-Null
# Replace this version's previous output of the same build type only.
$kind = if ($Debug) { 'debug' } else { 'release' }
Get-ChildItem $dest -File -Filter "lanova-android-$version-*$kind*" -ErrorAction SilentlyContinue | Where-Object { $_.Extension -in ".apk", ".aab" } | Remove-Item -Force
foreach ($f in $outputs) {
  # app-play-release.apk -> lanova-android-1.0.0-play-release.apk
  $name = $f.Name -replace '^app-', "lanova-android-$version-"
  if (-not $Debug -and $localSigned) { $name = $name -replace '-release\.', '-release-localsigned.' }
  Move-Item $f.FullName (Join-Path $dest $name) -Force
  Write-Host "  dist\android\$version\$name"
}
# dist holds the only copy: drop Gradle's output folders (the APKs and bundles are large).
foreach ($d in 'app\build\outputs\apk', 'app\build\outputs\bundle') { $p = Join-Path $android $d; if (Test-Path $p) { Remove-Item $p -Recurse -Force } }
