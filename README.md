# Lanova

Lanova lets you manage the files and folders of one device (the **host**) from any browser on the same local network.
Start Lanova on a Windows or Linux computer or an Android phone, then open its address, for example `http://192.168.1.5:7468`, on
any other device. There is nothing to install on the client side; the browser is the only client.

## Features

- **Full file manager in the browser:** browse, upload, download, rename, move, copy, star and share files and folders, with drag and drop, drag selection, a Drop Zone and keyboard shortcuts.
- **Background tasks with real progress:** move, copy, delete, Trash, Empty Trash, extract (ZIP, TAR, TAR.GZ, GZ) and compress to ZIP run on the host and can be cancelled.
- **Previews and editing:** images, video player, audio, PDF, Markdown and source code preview; a built-in text and code editor; checks that a file's content matches its extension.
- **Duplicate finder:** exact (SHA-256) and visually similar images across several folders, reviewed before anything goes to the Trash.
- **Trash:** app-managed Trash with restore, folder browsing and size summary.
- **Live updates:** storage and folder changes on the host appear in open browsers without reloading.
- **Users and roles:** administrator, editor and viewer roles with per-user folder access, managed in the host app.
- **Devices and shares:** see and disconnect signed-in browsers, block addresses, create expiring LAN-only share links.
- **Four web themes:** Aurora (default), Indigo, Meridian and Neon Light, each with light, dark and system modes. The host sets the default, each browser can pick its own.
- **Languages:** English and Hindi, from one shared translation set used by every interface.

## How it works

| Part | Path | Technology |
|---|---|---|
| Web interface | [`web/`](web/README.md) | React, TypeScript, Vite, Tailwind CSS; one folder per theme, all sharing `web/indigo/src` |
| Windows and Linux host | [`desktop/`](desktop/README.md) | Go, Wails v2 window, `net/http`, SQLite (PostgreSQL and MySQL optional), CLI in the same binary |
| Android host | [`android/`](android/README.md) | Kotlin, Ktor, Jetpack Compose, Room; Android 8.0 (API 26) and later |
| Translations | [`i18n/`](i18n/README.md) | JSON per language and namespace, checked in every build |
| Icons | [`branding/`](branding/README.md) | `icon.svg`, the single source of every app icon |

Every host serves the same web build and implements the same REST API, documented in [docs/API.md](docs/API.md).
The overall design is described in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Getting started

### Requirements

| Tool | Needed for |
|---|---|
| Node.js 20+ and npm | building the web interface (all hosts) |
| Go 1.23+ and Wails CLI v2 (`go install github.com/wailsapp/wails/v2/cmd/wails@latest`) | the desktop host |
| Linux only: `build-essential pkg-config libgtk-3-dev libwebkit2gtk-4.1-dev` | the desktop GUI build (the headless build needs none of them) |
| JDK 17+ and Android SDK (platform 35, build-tools 35.0.0) | the Android host |

### All platforms at once

The web interface is the same on every host, so the root build scripts build it (with the icons and the
desktop GUI frontend) once and reuse the output for every target:

```powershell
powershell -ExecutionPolicy Bypass -File build.ps1                               # Windows, Linux (via WSL) and Android
powershell -ExecutionPolicy Bypass -File build.ps1 -Targets windows,android -SkipTests
```

```bash
./build.sh                                  # on Linux: Linux and Android
./build.sh --targets linux --linux-headless-only
```

Other options: `-SkipShared` / `--skip-shared` reuses the last shared build, `-AndroidDebug`, `-NoArm64`, and
`-WslDistro` (default `Ubuntu`). On Windows the Linux target builds in WSL on a copy in `~/lanova-build` and
sources `~/.lanova-build-env` first if it exists (for example to put Go and Wails on `PATH`).

### Desktop host (Windows and Linux)

```powershell
powershell -ExecutionPolicy Bypass -File desktop\scripts\build.ps1   # Windows
```

```bash
desktop/scripts/build.sh                   # Linux: GUI and headless binaries
desktop/scripts/build.sh --headless-only   # Linux without WebKitGTK
```

The scripts build every web theme, embed it, run the Go tests and write the binaries to `dist/<os>/<version>/`.
Run `lanova` for the window, or `lanova serve` for a headless server. See [desktop/README.md](desktop/README.md) for all CLI commands.

### Android host

Create `android/local.properties` with `sdk.dir=<path to your Android SDK>` if `ANDROID_HOME` is not set, then:

```powershell
android\scripts\build.ps1          # release APK and AAB for both flavors
android\scripts\build.ps1 -Debug   # debug APKs
```

On Linux and macOS use `android/scripts/build.sh`. There are two flavors: `play` (Storage Access Framework) and `full`
(All files access, for sideloading). Signing and the release process are described in [android/README.md](android/README.md).

### First sign-in

Open the address shown in the host app from a browser on the same network and sign in as `root` with password `root`.
The host app shows these credentials until you change the password, which you should do right away
(desktop: **Users** page or `lanova users passwd root`).

## Development

```bash
# Web interface with mock data, no host needed
cd web/indigo
npm install
npm run dev:mock

# Web interface against a local desktop host on port 7468
npm run dev

# Desktop host
cd desktop
go test -tags headless ./...
go run -tags headless . serve
wails dev

# Android unit tests
cd android
./gradlew testPlayDebugUnitTest
```

| Setting | Purpose |
|---|---|
| `LANOVA_HOME=<dir>` | Keeps all desktop host data (config, database, logs) in one folder, for portable use and testing |
| `lanova config set <key> <value>` | Changes host settings, such as `server.port` or `ui.webTheme` (`lanova config list` shows them all) |
| Port `7468` | Default server port, configurable in the host app |

Translations are checked with `node i18n/scripts/check.mjs`. Builds fail when a language is missing a key.

## Project structure

```text
web/          web interface themes (indigo owns the application code)
desktop/      Windows and Linux host: Go server, Wails window, CLI
android/      Android host: Kotlin, Ktor, Compose
i18n/         shared translations and the completeness check
branding/     app icon source and generator
docs/         architecture, REST API contract, decisions, implementation plans
dist/         local release output (not tracked in Git)
```

## Security

Lanova is designed for trusted local networks. Hosts refuse requests from outside the LAN, authenticate every request,
check permissions on the server and keep all paths inside the shared folders. Browser sessions use an HttpOnly cookie
with a CSRF header. Do not expose a Lanova host to the internet.

## Contributing

1. Read [CONTRIBUTING.md](CONTRIBUTING.md) (project rules) and [docs/DECISIONS.md](docs/DECISIONS.md) (decision log).
2. Keep the API contract, data types, mock and real services and both hosts in step for any contract change.
3. Add every user-visible text to `i18n/locales/en` and `i18n/locales/hi`.
4. Run the tests and builds of the parts you touched, and add an entry under *Unreleased* in [CHANGELOG.md](CHANGELOG.md).
5. Use Conventional Commits (`feat:`, `fix:`, `docs:`, `refactor:`, `chore:`), one logical change per commit.
