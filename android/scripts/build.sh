#!/usr/bin/env bash
# Lanova Android host — repeatable release build (see build.ps1 for details).
# Usage: android/scripts/build.sh [--debug]
set -euo pipefail
android="$(cd "$(dirname "$0")/.." && pwd)"
root="$(dirname "$android")"
version="$(tr -d '[:space:]' < "$android/VERSION")"

# Every web theme with a package.json, indigo (the default) first.
themes="indigo $(for d in "$root"/web/*/; do t="$(basename "$d")"; [ "$t" != indigo ] && [ -f "$d/package.json" ] && echo "$t" || true; done | sort)"
for t in $themes; do
  echo "==> Build web theme $t"
  (cd "$root/web/$t" && npm ci && npm run build)
done
(cd "$root/branding" && { [ -d node_modules ] || npm ci; } && node generate.mjs)

cd "$android"
if [ "${1:-}" = "--debug" ]; then
  ./gradlew --no-daemon assembleDebug
  outputs=$(find app/build/outputs/apk -name '*debug*.apk')
else
  local_signed=0
  [ -f keystore.properties ] || { local_signed=1; echo "WARNING: keystore.properties missing: release output is signed with the local debug key (installable for testing, not for publishing)." >&2; }
  ./gradlew --no-daemon assembleRelease bundleRelease
  outputs=$(find app/build/outputs/apk app/build/outputs/bundle \( -name '*release*.apk' -o -name '*release*.aab' \))
fi

dest="$root/dist/android/$version"
mkdir -p "$dest"
# Replace this version's previous output of the same build type only.
kind=release; [ "${1:-}" = "--debug" ] && kind=debug
rm -f "$dest"/lanova-android-"$version"-*"$kind"*
for f in $outputs; do
  name="$(basename "$f" | sed "s/^app-/lanova-android-$version-/")"
  [ "${local_signed:-0}" = 1 ] && name="$(echo "$name" | sed 's/-release\./-release-localsigned./')"
  cp "$f" "$dest/$name"
  echo "  dist/android/$version/$name"
done
