#!/usr/bin/env bash
# Builds Lanova for several platforms in one run, building the shared parts only once
# (icons, every web/<theme>/dist, desktop/gui/dist), then each target reuses that output.
# See build.ps1 for the Windows version (which also builds Windows binaries and Linux via WSL).
#
# Usage: ./build.sh [--targets linux,android] [--skip-tests] [--skip-shared] [--android-debug]
#                   [--linux-headless-only] [--no-arm64]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
TARGETS="linux,android" SKIP_TESTS=0 SKIP_SHARED=0 ANDROID_DEBUG=0 HEADLESS_ONLY=0 ARM64=1
while [ $# -gt 0 ]; do
  case "$1" in
    --targets) TARGETS="$2"; shift ;;
    --skip-tests) SKIP_TESTS=1 ;;
    --skip-shared) SKIP_SHARED=1 ;;
    --android-debug) ANDROID_DEBUG=1 ;;
    --linux-headless-only) HEADLESS_ONLY=1 ;;
    --no-arm64) ARM64=0 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
for t in ${TARGETS//,/ }; do
  case "$t" in linux|android) ;; *) echo "unknown target $t (linux, android; Windows builds use build.ps1)" >&2; exit 2 ;; esac
done
step() { printf '\n\033[35m=== %s ===\033[0m\n' "$*"; }

if [ "$SKIP_SHARED" = 0 ]; then
  step "Shared: icons"
  (cd "$ROOT/branding" && npm ci --no-audit --no-fund && node generate.mjs)
  THEMES="indigo $( (for d in "$ROOT"/web/*/; do n="$(basename "$d")"; [ -f "$d/package.json" ] && [ "$n" != indigo ] && echo "$n"; done; true) | sort | tr '\n' ' ')"
  for theme in $THEMES; do
    step "Shared: web interface theme web/$theme/"
    (cd "$ROOT/web/$theme" && npm ci --no-audit --no-fund && npm run build)
  done
  if [[ ",$TARGETS," == *",linux,"* ]] && [ "$HEADLESS_ONLY" = 0 ]; then
    step "Shared: desktop GUI frontend (desktop/gui/)"
    (cd "$ROOT/desktop/gui" && npm ci --no-audit --no-fund && npm run build)
  fi
fi
[ -f "$ROOT/web/indigo/dist/index.html" ] || { echo "web/indigo/dist/index.html missing; run without --skip-shared" >&2; exit 1; }

for t in ${TARGETS//,/ }; do
  case "$t" in
    linux)
      step "Target: Linux"
      args=(--skip-frontend --skip-icons)
      [ "$SKIP_TESTS" = 1 ] && args+=(--skip-tests)
      [ "$HEADLESS_ONLY" = 1 ] && args+=(--headless-only)
      [ "$ARM64" = 1 ] && args+=(--arm64)
      "$ROOT/desktop/scripts/build.sh" "${args[@]}" ;;
    android)
      step "Target: Android"
      args=(--skip-web --skip-icons)
      [ "$ANDROID_DEBUG" = 1 ] && args+=(--debug)
      "$ROOT/android/scripts/build.sh" "${args[@]}" ;;
  esac
done
printf '\n\033[32mAll targets built: %s\033[0m\n' "$TARGETS"
