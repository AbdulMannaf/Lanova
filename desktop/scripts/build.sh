#!/usr/bin/env bash
# Builds the Lanova desktop host for Linux: web UI, desktop GUI, Go binaries.
#
#   1. web/<theme>/ npm ci + build -> each copied into internal/webui/static/<theme> (embedded)
#   2. desktop/gui npm ci + build  -> embedded into the GUI binary by Wails
#   3. go test ./...
#   4. GUI build      (wails build, CGO + WebKitGTK 4.1)  -> lanova
#   5. Headless build (CGO_ENABLED=0, static, no GUI)     -> lanova-headless
#   --webkit 4.0 links the GUI to WebKitGTK 4.0 instead and names it lanova-focal, for Ubuntu 20.04,
#   Debian 11 and other distros without WebKitGTK 4.1. Build it on the oldest target distro so the
#   glibc it needs is available there.
#   Output: dist/linux/<version>/ plus SHA256SUMS.txt. .deb/AppImage packaging comes in a later stage.
#
# Requirements: Go 1.23+, Node.js 20+, Wails CLI v2, and for the GUI build:
#   sudo apt-get install -y build-essential pkg-config libgtk-3-dev libwebkit2gtk-4.1-dev
#
#   (with --webkit 4.0: libwebkit2gtk-4.0-dev instead of libwebkit2gtk-4.1-dev)
#
# Usage: desktop/scripts/build.sh [--version X.Y.Z] [--skip-tests] [--skip-frontend] [--skip-icons]
#                                 [--headless-only] [--webkit 4.0|4.1] [--arm64]
#   --skip-frontend / --skip-icons reuse web/<theme>/dist, desktop/gui/dist and the generated icons
#   as they are (the root build.sh / build.ps1 builds them once for every platform).
#   --arm64 also cross-compiles lanova-headless-arm64.
set -euo pipefail

DESKTOP="$(cd "$(dirname "$0")/.." && pwd)"
ROOT="$(dirname "$DESKTOP")"
VERSION="$(tr -d '[:space:]' < "$DESKTOP/VERSION")"
SKIP_TESTS=0 SKIP_FRONTEND=0 SKIP_ICONS=0 HEADLESS_ONLY=0 WEBKIT=4.1 ARM64=0
while [ $# -gt 0 ]; do
  case "$1" in
    --version) VERSION="$2"; shift ;;
    --skip-tests) SKIP_TESTS=1 ;;
    --skip-frontend) SKIP_FRONTEND=1 ;;
    --skip-icons) SKIP_ICONS=1 ;;
    --headless-only) HEADLESS_ONLY=1 ;;
    --arm64) ARM64=1 ;;
    --webkit) WEBKIT="$2"; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
case "$WEBKIT" in
  4.1) WEBKIT_TAGS="-tags webkit2_41" GUI_NAME=lanova ;;
  4.0) WEBKIT_TAGS="" GUI_NAME=lanova-focal ;;
  *) echo "--webkit must be 4.0 or 4.1" >&2; exit 2 ;;
esac
OUT="$ROOT/dist/linux/$VERSION"
export PATH="$PATH:$HOME/go/bin:/usr/local/go/bin"

step() { printf '\n\033[36m==> %s\033[0m\n' "$*"; }
for t in go; do command -v "$t" >/dev/null || { echo "$t not found; see desktop/README.md" >&2; exit 1; }; done
if [ "$HEADLESS_ONLY" = 0 ]; then
  command -v wails >/dev/null || { echo "wails not found (go install github.com/wailsapp/wails/v2/cmd/wails@latest)" >&2; exit 1; }
  pkg-config --exists "webkit2gtk-$WEBKIT" || { echo "WebKitGTK $WEBKIT headers missing (libwebkit2gtk-$WEBKIT-dev); use --headless-only to skip the GUI" >&2; exit 1; }
fi

COMMIT="$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
LDFLAGS="-s -w -X lanova/desktop/internal/version.Version=$VERSION -X lanova/desktop/internal/version.Commit=$COMMIT -X lanova/desktop/internal/version.Date=$DATE"

# Web interface themes: every web/<theme>/ that has a package.json, indigo (the default) first.
THEMES="indigo $( (for d in "$ROOT"/web/*/; do n="$(basename "$d")"; [ -f "$d/package.json" ] && [ "$n" != indigo ] && echo "$n"; done; true) | sort | tr '\n' ' ')"

if [ "$SKIP_ICONS" = 0 ]; then
  step "Generating icons from branding/icon.svg"
  (cd "$ROOT/branding" && npm ci --no-audit --no-fund && node generate.mjs)
fi

if [ "$SKIP_FRONTEND" = 0 ]; then
  for theme in $THEMES; do
    step "Building web interface theme (web/$theme/)"
    (cd "$ROOT/web/$theme" && npm ci --no-audit --no-fund && npm run build)
  done
  if [ "$HEADLESS_ONLY" = 0 ]; then
    step "Building desktop GUI (desktop/gui/)"
    (cd "$DESKTOP/gui" && npm ci --no-audit --no-fund && npm run build)
  fi
fi

step "Embedding the production web interface themes"
STATIC="$DESKTOP/internal/webui/static"
find "$STATIC" -mindepth 1 ! -name .gitkeep -exec rm -rf {} +
for theme in $THEMES; do
  if [ ! -f "$ROOT/web/$theme/dist/index.html" ]; then
    [ "$theme" = indigo ] && { echo "web/indigo/dist/index.html missing" >&2; exit 1; }
    echo "warning: web/$theme/dist missing; theme not embedded" >&2; continue
  fi
  mkdir -p "$STATIC/$theme"
  cp -r "$ROOT/web/$theme/dist/." "$STATIC/$theme/"
  find "$STATIC/$theme" -name '*.map' -delete
done
[ -f "$STATIC/indigo/index.html" ] || { echo "web/indigo/dist/index.html missing" >&2; exit 1; }

cd "$DESKTOP"
mkdir -p "$OUT"
if [ "$SKIP_TESTS" = 0 ]; then step "Running tests"; CGO_ENABLED=0 go test -tags headless ./...; fi

if [ "$HEADLESS_ONLY" = 0 ]; then
  step "Building GUI binary (WebKitGTK $WEBKIT)"
  # shellcheck disable=SC2086
  wails build -s -m -skipbindings -trimpath $WEBKIT_TAGS -ldflags "$LDFLAGS"
  cp packaging/bin/lanova "$OUT/$GUI_NAME"
fi

step "Building headless binary (static)"
CGO_ENABLED=0 go build -tags headless -trimpath -ldflags "$LDFLAGS" -o "$OUT/lanova-headless" .
if [ "$ARM64" = 1 ]; then
  step "Building headless binary (arm64, static)"
  CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -tags headless -trimpath -ldflags "$LDFLAGS" -o "$OUT/lanova-headless-arm64" .
fi

step "Writing checksums"
(cd "$OUT" && sha256sum lanova* > SHA256SUMS.txt)
printf '\n\033[32mDone: %s\033[0m\n' "$OUT"
ls -lh "$OUT"
