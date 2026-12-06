# Lanova Architecture

Project-wide rules are in [CONTRIBUTING.md](../CONTRIBUTING.md), decisions in [DECISIONS.md](DECISIONS.md); the REST contract is in [API.md](API.md).

## Overview

```
 Client devices (any browser, same LAN)
        │  HTTP  http://<host-ipv4>:7468
        ▼
 ┌───────────────────────── Host device ─────────────────────────┐
 │  Lanova host app                                              │
 │   ├─ static web UI  (web/<theme>/dist, selected per page load)  │
 │   ├─ REST API       (/api/…, contract in docs/API.md)         │
 │   ├─ auth + access control (per device)                       │
 │   └─ filesystem adapter (platform-specific volumes/permissions)│
 │  Windows/Linux: desktop/ (Go+Wails) Android: android/ (Kotlin/Ktor)│
 └───────────────────────────────────────────────────────────────┘
```

## Layers

| Layer | Shared? | Where |
|---|---|---|
| Web UI | Shared by all hosts | `web/<theme>/` (default `web/indigo/`; `web/aurora/` reuses its code; host-selected, see web/README.md) |
| Data model + REST contract | Shared | `web/indigo/src/types/index.ts`, `docs/API.md` |
| HTTP server, auth, device management | Per backend, same behaviour | `desktop/`, `android/` |
| Filesystem / storage adapter | Platform-specific | `desktop/`, `android/` |
| Host-side native UI (tray, start/stop, approvals) | Per platform | `desktop/`, `android/` |

## Frontend internals

See [web/indigo/README.md](../web/indigo/README.md#architecture). Components call service
interfaces (`web/indigo/src/services/types.ts`); `services/index.ts` selects the mock or REST
implementation. Mutations emit change events so all views refetch from one source. Resources used by every theme (icons, manifest, `theme-init.js`, env files, Vite build settings with hashed asset names) live in `web/shared/` ([web/README.md](../web/README.md#shared-resources-shared)).

Clients are always web browsers; there are no native client apps (ADR-7). Desktop and Android
hosts are independent codebases kept compatible through the web UI and API (ADR-9).

## Android host internals

```
 MainActivity (Compose: Server · Storage · Users · Roles · Settings)   ── host controls only
        │ ServerController (state flow)
        ▼
 ServerService (foreground, specialUse) ── Ktor CIO 0.0.0.0:7468 ──► lanovaModule
        │                                         ├─ LAN/Host/interface guards, CSP, JSON errors
        │                                         ├─ AuthRoutes   ── AuthService (Argon2id, sessions, lockout)
        │                                         ├─ FilesRoutes  ── FilesService ─┐
        │                                         ├─ HostRoutes   ── Trash, Activity, Undo, Devices
        │                                         └─ web UI from APK assets (webui/<theme>)  
        ▼                                                                       ▼
 VolumeRegistry ── StorageProvider: FileStorageProvider (All files access, SD/USB dirs)
                                    SafStorageProvider  (picked folders, SD/USB trees)
 Room (LanovaDatabase, migrations 1→5) · HostSettings · AppLog · WorkManager maintenance
```

- `server/`, `auth/`, `files/` and `storage/` hold no UI code; HTTP tests run on the JVM with Robolectric.
- Item ids are `p<base64url("volumeId:path")>`; client input never becomes a filesystem path, URI or document id.
- Volumes, capabilities and per-user scopes are described in [android/README.md](../android/README.md).

## Internationalization

Every UI reads translations from the shared `i18n/` folder (ADR-18): `locales/<code>/<namespace>.json`
plus `meta.json`, through the framework-free runtime `i18n/runtime/i18n.ts`. Each Vite app bundles the
namespaces it needs with `import.meta.glob`; languages are discovered from folders. Details and the
"add a language" guide: [i18n/README.md](../i18n/README.md).

## Desktop database layer

The desktop host stores users, roles, sessions, stars, the trash index and activity in
SQLite by default, or in PostgreSQL, MySQL, MariaDB or SQL Server (`database.driver`).

- Application code writes neutral SQL once. `internal/db` rewrites it through a per-engine `Dialect`, which covers placeholders, quoting, insert-ignore and upsert, LIKE escaping, generated ids, identity handling and error classification.
- Each engine family has its own goose migration set, with the same version numbers.
- Stored values are identical on every engine: RFC 3339 text timestamps, 0/1 booleans and integer ids. Portable backups (gzip'd JSON lines) and `lanova db migrate-to` are therefore verified straight copies.

Decision record, MongoDB evaluation and how to add an engine:
[decisions/database-support.md](decisions/database-support.md).

## Backends (planned)

Each backend must:

1. Serve the frontend build at `/` and the API at `/api` on port 7468 (configurable).
2. Implement every route in `docs/API.md` with identical JSON shapes and status codes.
3. Report `ServerInfo` with `platform` (`windows` | `linux` | `android`) and its localhost + IPv4 addresses.
4. Map host storage to `Volume`s, mark protected locations `readOnly`, and reject paths outside shared roots.
5. Enforce authentication and per-device `AccessLevel` on every request.

## Releases

Built artifacts go to `dist/<os>/<version>/` on the build machine; the folder is not tracked in Git.

## Adding a platform

Add the host app (new folder or new build target), a `dist/<os>/` folder, an `OsFamily`
value in `web/indigo/src/types/index.ts` if needed, and update CONTRIBUTING.md, this file and CHANGELOG.md.
