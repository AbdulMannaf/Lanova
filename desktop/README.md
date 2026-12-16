# Lanova — Desktop host (Windows + Linux)

The desktop host runs on the computer whose files you want to manage. It serves the shared web
interface (`web/indigo/`) and the REST API to browsers on the same local network, and provides a
native window for host controls. Rules: [CONTRIBUTING.md](../CONTRIBUTING.md) · plan: [docs/plans/desktop-implementation-plan.md](../docs/plans/desktop-implementation-plan.md).

**Status:** stages 1–4 are done, and the core of stages 5, 8 and 10 is done. You can sign in to the web UI and manage real files under each user's permissions and allowed folders.

Still to come:
- background tasks for long copies and moves
- live updates
- chunked, resumable uploads
- archives
- desktop GUI screens for users, roles and tasks

**First sign-in:** `root` / `root`. This is the administrator, with every permission and all drives. Change the password with `lanova users passwd root`.

**If the window does not appear:** check `crash.log` in the log folder (`lanova config path`). Fatal errors are also shown in a dialog.

**Testing the GUI:** test a real Explorer launch (double-click). Starting it from a terminal behaves differently, and that's how a launch bug went unnoticed: cobra's Windows "mousetrap" used to kill Explorer launches.

**Protected locations:** drives and mount points, OS system folders (separate Windows and Linux lists in `internal/fsx/protect_*.go`) and Lanova's own folders can't be changed through Lanova, even by root. See docs/API.md.

## One binary, three ways to run it

| Command | What it does |
|---|---|
| `lanova` | Opens the desktop window (GUI build). |
| `lanova serve [--port N] [--bind IP,...] [--no-browser]` | Runs the web server in the foreground without a window, until Ctrl+C. |
| `lanova server status\|start\|stop\|restart` | Controls the running instance (GUI or `serve`). `start` runs in the foreground when nothing is running. |
| `lanova config path\|list\|get <key>\|set <key> <value>` | Reads and changes settings (validated; a running instance reloads them). |
| `lanova db status\|drivers\|backup [file] [--portable]\|restore <file>` | Driver, location and schema version; online backup; restore (Lanova must be stopped). |
| `lanova db migrate-to --driver X [--host --port --database --user --password --params \| --dsn \| --path] [--force]` | Copies all data to another database and switches to it (see [Database](#database)). |
| `lanova logs [-n 50] [-f]` · `lanova activity [-n 30] [--json]` | Application log and activity history. |
| `lanova users list\|add\|passwd\|roles\|scope add\|scope clear\|enable\|disable\|delete` | Manage users, roles (`administrator`, `editor`, `viewer`) and accessible folders, e.g. `lanova users add alice --role editor` then `lanova users scope add alice D:\Shared`. |
| `lanova version` | Version, commit and build date. |

Two builds are produced per OS:

- **GUI build** (`lanova`, `lanova.exe`): window and CLI. On Linux it needs WebKitGTK 4.1 (`lanova-focal`, built with `--webkit 4.0`, uses WebKitGTK 4.0 for Ubuntu 20.04). On Windows it needs WebView2, which is preinstalled on Windows 10/11.
- **Headless build** (`lanova-headless`): server and CLI only, with no GUI dependencies. Use it on servers and for scripting. While it runs in the foreground and a network connects or disconnects (checked every 5 seconds), the console clears and prints the connection details again with what changed; when the output is redirected to a file, the change is appended instead.

On Windows the GUI build is a GUI-subsystem program: its CLI output appears in the terminal, but the
shell does not wait for it, so use `lanova-headless.exe` in scripts.

The GUI and the CLI share one configuration file, one database and one code path (`internal/app`).
A running instance writes `instance.json` (owner-only) to the data directory and accepts CLI
commands on a random loopback port, protected by a random token. Only one instance runs at a time.
Launching the GUI a second time brings the existing window to the front.

## Locations

| | Windows | Linux |
|---|---|---|
| Config file | `%APPDATA%\Lanova\lanova.json` | `$XDG_CONFIG_HOME/lanova/lanova.json` |
| Data + database | `%LOCALAPPDATA%\Lanova` (`lanova.db`) | `$XDG_DATA_HOME/lanova` |
| Logs | `%LOCALAPPDATA%\Lanova\Logs` | `$XDG_STATE_HOME/lanova/logs` |
| Cache | `%LOCALAPPDATA%\Lanova\Cache` | `$XDG_CACHE_HOME/lanova` |

- Data, log and cache directories and the database file can be changed in the config (`storage.*`, `database.path`).
- `LANOVA_HOME=<dir>` puts everything under one folder, which is useful for portable use and tests.
- User data never lives in the installation directory.

## Database

SQLite is the default and needs no setup. The other options are PostgreSQL, MySQL,
MariaDB and Microsoft SQL Server. All drivers are pure Go, so `CGO_ENABLED=0` builds work.
Design, the MongoDB decision and how to add an engine: [docs/decisions/database-support.md](../docs/decisions/database-support.md).

```json
"database": { "driver": "postgres", "host": "db.lan", "port": 5432, "database": "lanova",
              "user": "lanova", "password": "…", "params": "sslmode=require" }
```

- `driver`: `sqlite` | `postgres` | `mysql` | `mariadb` | `sqlserver`.
- `port` 0 means the driver's default.
- `params` is a URL query of driver options.
- `dsn` (optional) replaces the structured fields.
- `path` is the SQLite file.
- The password is kept in `lanova.json`, which is owner-only (0600), and is never logged or shown by `lanova config`.
- Create an empty database and a user that may create tables. Lanova creates its schema with goose migrations on start (`internal/db/migrations/<engine>`).

**Moving to another database.** Stop Lanova, then run:

```sh
lanova db migrate-to --driver postgres --host db.lan --database lanova --user lanova   # prompts for the password
lanova db migrate-to --driver sqlite                                                    # back to <dataDir>/lanova.db
```

`migrate-to` runs these steps:

1. Test the connection.
2. Create the target schema.
3. Require the target to have no Lanova data. `--force` empties only the Lanova tables.
4. Copy every table in one transaction.
5. Verify the row counts.
6. Print the counts and switch `lanova.json`.

The old database is not changed, so you can switch back. In the desktop window
(Database page) the same migration stops the web server, and Lanova must be restarted afterwards.

**Backups.**

- On SQLite, `lanova db backup` writes a compacted `.db` copy (`VACUUM INTO`).
- `--portable`, which is the only format for server databases, writes `*.lanova.jsonl.gz`. It restores into **any** engine.
- `lanova db restore <file>` accepts both formats:
  - Restoring a `.db` file on SQLite replaces the file and keeps the old one.
  - Otherwise every Lanova table is replaced in one verified transaction. A `pre-restore-*.lanova.jsonl.gz` of the current data is written first.
- Backups go to `<dataDir>/backups` by default.

## Optional: ffmpeg

With `ffmpeg` on `PATH`, the host makes thumbnails for videos and converts videos the browser cannot play while they are watched (docs/API.md "Video streaming"; at most three at once). Without it, those videos can only be downloaded.

## Security in this stage

- Only clients from loopback, private (RFC 1918 / ULA) or link-local addresses are accepted. Anything else gets 403.
- The `Host` header must be an IP, `localhost` or this computer's name. This blocks DNS rebinding (421).
- Responses carry a CSP, `nosniff`, `X-Frame-Options`, `Referrer-Policy` and COOP headers.
- Logs and activity details redact passwords, tokens, cookies and DSNs (including the database password).

## Build environment

| Tool | Windows | Linux (Ubuntu) |
|---|---|---|
| Go 1.23+ | `winget install GoLang.Go` | go.dev tarball |
| Node.js 20+ and npm | nodejs.org | nodejs.org or NodeSource |
| Wails CLI v2 | `go install github.com/wailsapp/wails/v2/cmd/wails@latest` | same |
| GUI system libraries | WebView2 (preinstalled) | `sudo apt-get install build-essential pkg-config libgtk-3-dev libwebkit2gtk-4.1-dev` |

Check the environment with `wails doctor`.

## Build

```powershell
powershell -ExecutionPolicy Bypass -File desktop\scripts\build.ps1            # Windows
```
```bash
desktop/scripts/build.sh                 # Linux (GUI + headless)
desktop/scripts/build.sh --headless-only # Linux without WebKitGTK
desktop/scripts/build.sh --webkit 4.0 --skip-tests   # lanova-focal, run on Ubuntu 20.04
```

**Older distributions (Ubuntu 20.04, Debian 11).** These have no WebKitGTK 4.1 and an older glibc than the
regular `lanova` build needs. Run `build.sh --webkit 4.0` *on* Ubuntu 20.04 (a WSL `Ubuntu-20.04` distro or
an `ubuntu:20.04` container) with `libwebkit2gtk-4.0-dev` installed instead of `libwebkit2gtk-4.1-dev`.
It produces `lanova-focal`, which also runs on newer distributions that still ship WebKitGTK 4.0.
The headless builds are static and already run on 20.04.

The scripts:

1. Build every `web/<theme>/` (indigo first) and copy only each `web/<theme>/dist` into `internal/webui/static/<theme>/` (embedded).
2. Build `gui/`.
3. Run the Go tests.
4. Build the GUI and headless binaries with the version from `VERSION`.
5. Write everything plus `SHA256SUMS.txt` to `dist/<os>/<version>/`.

Installers (NSIS, .deb, AppImage) come in stage 14. Node.js is needed only to build, never to run.

## Development

```powershell
cd desktop
go test -tags headless ./...      # unit tests
go run -tags headless . serve     # headless server against your real config
wails dev                         # GUI with hot reload (gui/ Vite dev server)
```

Set `LANOVA_HOME` to a scratch folder to keep development data separate.

## Layout

```
desktop/
├── main.go, main_gui.go, main_headless.go   entry point; build tag `headless` drops the GUI
├── internal/
│   ├── app/       lifecycle, single instance + CLI control endpoint, browser opener
│   ├── api/       REST handlers (docs/API.md)
│   ├── server/    start/stop/restart, listeners, LAN-only + Host guards, security headers
│   ├── webui/     embedded frontend build (static/ is filled by the build script)
│   ├── netinfo/   IPv4 discovery, interface watch, LAN classification
│   ├── config/    OS paths, lanova.json, validation, atomic writes
│   ├── db/        dialect layer (SQLite, PostgreSQL, MySQL/MariaDB, SQL Server), goose migrations per engine, backup/restore, data migration
│   ├── activity/  activity history
│   ├── logs/      slog JSON + rotation (lumberjack) + redaction
│   ├── sysinfo/   host name and OS label
│   ├── cli/       cobra commands
│   └── gui/       Wails bridge (Go methods called by gui/)
├── gui/           desktop window UI (React + Tailwind, reuses web/indigo/src/styles/index.css)
├── packaging/     Wails build dir: icons, manifests (bin/ is ignored)
├── scripts/       build.ps1, build.sh
└── VERSION
```
