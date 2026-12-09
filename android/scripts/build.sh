#!/usr/bin/env bash
# Lanova Android host — repeatable release build (see build.ps1 for details).
# Usage: android/scripts/build.sh [--debug] [--skip-web] [--skip-icons]
set -euo pipefail
debug=0 skip_web=0 skip_icons=0
for a in "$@"; do
  case "$a" in
    --debug) debug=1 ;; --skip-web) skip_web=1 ;; --skip-icons) skip_icons=1 ;;
    *) echo "unknown option $a" >&2; exit 2 ;;
  esac
done
android="$(cd "$(dirname "$0")/.." && pwd)"
root="$(dirname "$android")"
version="$(tr -d '[:space:]' < "$android/VERSION")"

# Every web theme with a package.json, indigo (the default) first.
themes="indigo $(for d in "$root"/web/*/; do t="$(basename "$d")"; [ "$t" != indigo ] && [ -f "$d/package.json" ] && echo "$t" || true; done | sort)"
[ "$skip_web" = 1 ] && themes=""
for t in $themes; do
  echo "==> Build web theme $t"
  (cd "$root/web/$t" && npm ci && npm run build)
done
[ "$skip_icons" = 1 ] || (cd "$root/branding" && { [ -d node_modules ] || npm ci; } && node generate.mjs)

cd "$android"
if [ "$debug" = 1 ]; then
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
kind=release; [ "$debug" = 1 ] && kind=debug
rm -f "$dest"/lanova-android-"$version"-*"$kind"*.apk "$dest"/lanova-android-"$version"-*"$kind"*.aab
for f in $outputs; do
  name="$(basename "$f" | sed "s/^app-/lanova-android-$version-/")"
  [ "${local_signed:-0}" = 1 ] && name="$(echo "$name" | sed 's/-release\./-release-localsigned./')"
  cp "$f" "$dest/$name"
  echo "  dist/android/$version/$name"
done
