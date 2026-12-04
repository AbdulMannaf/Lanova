# Desktop Host — Implementation Plan (draft for approval)

Decisions: ADR-6…ADR-10 in [DECISIONS.md](../DECISIONS.md).
Legend: ✅ done · ◐ core done (remaining: 5 = pagination and async folder sizes; 8 = native trash, archive and extract; 10 = task panel, item states and recovery dialog; 11 = tasks and logs screens; 12 = running the PostgreSQL, MySQL, MariaDB and SQL Server tests against real servers).

Status: **approved 2026-11-28** (decisions recorded as ADR-11…ADR-17 in docs/DECISIONS.md).

## 1. Repository layout

```
desktop/
├── cmd/lanova/            main: GUI by default, CLI subcommands, --headless
├── internal/
│   ├── app/               lifecycle: config → db → services → server; graceful shutdown
│   ├── config/            OS-specific dirs (Windows %APPDATA%/%LOCALAPPDATA%, Linux XDG), lanova.json, validation
│   ├── db/                SQL layer (SQLite default, PostgreSQL, MySQL), goose migrations, backup/restore, DB-to-DB migration
│   ├── auth/              users, roles, permissions, sessions/tokens, Argon2id, login rate limiting
│   ├── fsx/               volumes/drives detection, path sandbox (scopes, symlink/junction checks, long paths), item IDs
│   ├── files/             list (paginated), metadata, search, preview/range, thumbnails, async dir sizes
│   ├── trash/             app trash + native (Windows Recycle Bin, freedesktop Trash) behind one interface
│   ├── tasks/             persistent queue, worker pool, item locks, safe points, recovery, undo journal
│   ├── transfer/          chunked resumable uploads, ranged downloads, streamed zip
│   ├── archive/           zip create/extract (zip-slip & zip-bomb guards); tar/gz extraction
│   ├── realtime/          WebSocket hub, per-user event filtering, resync on reconnect
│   ├── server/            net/http router, middleware (auth, LAN-only guard, CSRF, limits), embedded frontend
│   ├── netinfo/           IPv4 address detection, interface watch, bind selection
│   ├── activity/ logs/    activity history (DB), rotating logs (slog + lumberjack), redaction
│   └── update/            update checker, disabled by default (no network calls while disabled)
├── gui/                   Wails frontend (small React + Tailwind app reusing frontend design tokens)
├── packaging/             Wails build dir: icons, manifests; later NSIS script, .desktop file, nfpm.yaml
├── scripts/build.ps1, build.sh   one-command release build
└── README.md              setup, build, CLI reference
```

One Go module. GUI and CLI call the same `internal/app` services, so the configuration, database and behaviour are shared. A second CLI process talks to a running instance over a local control endpoint (loopback-only, token in the user's config dir), so `lanova server stop`, `lanova tasks list` and similar commands work while the GUI is running.

## 2. Build outputs

| Output | Contents |
|---|---|
| `dist/windows/<v>/Lanova-<v>-setup.exe` | NSIS installer (Start menu, uninstaller, WebView2 bootstrap) |
| `dist/windows/<v>/lanova-<v>-portable.exe` | single executable, no install |
| `dist/windows/<v>/lanova-headless-<v>.exe` | server + CLI, no GUI |
| `dist/linux/<v>/lanova_<v>_amd64.deb` | GUI build, depends on `libwebkit2gtk-4.1-0` |
| `dist/linux/<v>/Lanova-<v>-x86_64.AppImage` | GUI build |
| `dist/linux/<v>/lanova-headless-<v>-linux-amd64.tar.gz` | static headless server + CLI, plus a systemd unit |

`scripts/build.*` runs `npm ci && npm run build` in `web/indigo/`, copies only `web/indigo/dist` into the embed directory, runs the Go tests, builds every output for the current OS, and writes checksums. Linux GUI builds need CGO and WebKitGTK headers, so they must be built on Linux (native, WSL2 or the provided Docker image). Windows builds need no CGO.

## 3. API evolution

`docs/API.md` grows into v1 of the real contract; the frontend's mock and REST services are updated together. Additions:

- **Auth:** `POST /auth/login` · `POST /auth/logout` · `GET /auth/me` (user, effective permissions, scopes).
- **Capabilities:** `GET /capabilities` (platform, trash methods, archive formats, limits). The UI adapts to it, and Android uses the same mechanism later.
- **Listing:** `GET /folders/:id/children?cursor=&limit=` returns `{ items, nextCursor }`. Folder `size`/`itemCount` may be `null` (pending) and arrive later over WebSocket.
- **Tasks:**
  - `GET /tasks` · `GET /tasks/:id`
  - `POST /tasks/:id/{pause,resume,cancel,retry,undo}` · `POST /tasks/{pause-all,resume-all}`
  - `PUT /tasks/order`
  - `GET /tasks/recovery` · `POST /tasks/recovery`
  - Copy, move, delete, trash, restore, archive and extract return `202 { task }` instead of finishing inside the request.
- **Archives:** `POST /files/archive` `{ itemIds, destinationFolderId, name, format }` · `POST /files/extract` `{ id, destinationFolderId }`.
- **New file:** `POST /files` `{ name, parentId }` (the brief asks for creating files).
- **Uploads:** `POST /uploads` (create a session: size, name, relative path, parent) → `PATCH /uploads/:id` (chunk with `Upload-Offset`) · `HEAD /uploads/:id` (resume offset) · `DELETE /uploads/:id`. Assembled into a temp file and renamed into place atomically.
- **Downloads:** `GET /files/:id/content` supports HTTP `Range` and `ETag`. Multi-item and folder zips are streamed without temp files.
- **Real-time:** `GET /ws`. Events: `task.*`, `queue.reordered`, `item.state`, `item.meta`, `fs.changed`, `volume.changed`, `server.info`. Each carries a sequence number so a reconnecting client can resync.
- **Errors:** unchanged format `{ message, details? }`, plus `423 Locked` for items held by another task.

## 4. Stages

Each stage ends with `go test ./...`, a frontend build and doc updates (`CHANGELOG.md`, `desktop/README.md`, `docs/API.md` where touched).

| # | Stage | Done when |
|---|---|---|
| 1 ✅ | **Scaffold:** Go module, Wails project, config dirs, slog logging with rotation and redaction, cobra CLI skeleton, build script skeleton | `lanova --version` and an empty GUI window run on Windows |
| 2 ✅ | **Database:** SQLite + goose migrations, repositories, backup/restore, error handling | fresh DB auto-created; upgrade test keeps data |
| 3 ✅ | **Server core:** embedded `web/indigo/dist`, IPv4 detection + interface watch, bind selection, LAN-only guard, start/stop/restart, auto-open browser (default on) | UI loads from localhost and the LAN IP |
| 4 ✅ | **Auth & access control:** users, roles, stable permission IDs with editable display names, scopes (all / drives / volumes / folders), root/root seeding, tokens with expiry and revocation, lockout, path sandbox incl. symlinks/junctions | server-side permission tests pass; traversal tests fail closed |
| 5 ◐ | **Read-only file API:** volumes and drives (incl. removable), paginated listing, metadata, search, preview with Range, thumbnails, async folder sizes (separate worker pool) | browsing works against the real disk |
| 6 | **Real-time hub:** WebSocket, per-user filtering, reconnect and resync | two browsers stay in sync |
| 7 | **Task engine:** persistent queue, configurable concurrency, FIFO + reorder, full status set, item locks (423), safe-point pause and cancel, temp-file-then-rename writes, undo journal, startup recovery requiring user choice | crash and resume tests pass |
| 8 ◐ | **Operations:** create, rename, copy, move, duplicate, app trash + native trash with capability-based fallback, restore, permanent delete, zip archive/extract, star, activity history | every frontend operation works for real |
| 9 | **Transfers:** chunked resumable uploads (files, folders, drag-and-drop), ranged downloads, streamed zip | multi-GB upload resumes after a network drop |
| 10 ◐ | **Frontend integration:** login page and token handling, API base from `window.location`, task panel driven by server tasks, item state badges, capability-driven disabling, pending sizes, recovery dialog | every page shows server data; design unchanged |
| 11 ◐ | **Desktop GUI:** Server, Users, Roles, Tasks, Settings, Logs, Database screens; recovery prompt at startup; default-password warning | all admin features available without the web UI |
| 12 ◐ | **Database switching:** PostgreSQL/MySQL connection test, guided copy of all data, verification, then switch | SQLite → PostgreSQL → MySQL round trip keeps all data |
| 13 | **Update system:** config file, disabled by default, check/consent/forced flows, no network calls while disabled | unit tests with a fake update server |
| 14 | **Packaging:** NSIS installer, portable exe, .deb, AppImage, headless builds; final build scripts and docs | outputs land in `dist/<os>/<version>/` |
| 15 | **Verification:** full test matrix from brief §28 on Windows 11 and Ubuntu (WSL2/VM), edge cases, test report | report committed in `docs/` |

## 5. Key technical choices (minor, proceeding unless you object)

- Go 1.23+, Wails v2 (stable).
- Libraries:
  - `modernc.org/sqlite`, `pgx`, `go-sql-driver/mysql`, `goose`
  - `coder/websocket`, `cobra`, `lumberjack`
  - `golang.org/x/crypto/argon2`, `golang.org/x/sys` (Windows Shell and volume APIs)
- Archives: zip create/extract (standard library), plus tar, tar.gz and tar.xz extraction. 7z/rar extraction is out of scope (no pure-Go writer, licensing issues).
- Defaults:
  - port 7468 (was 8080 before 1.0; falls back to the next free port only when asked)
  - max concurrent tasks 2
  - token lifetime 7 days, sliding
  - lockout after 5 failures for 5 minutes per user and IP
- Web UI Settings stays per-browser (theme, view and similar). Server settings live only in the desktop GUI and CLI.
