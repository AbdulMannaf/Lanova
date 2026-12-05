# Contributing to Lanova

Lanova is one product with several parts: the web interface in `web/`, the Windows and Linux host in `desktop/` and the
Android host in `android/`. This guide lists the rules every change follows. Architectural decisions are recorded in
[docs/DECISIONS.md](docs/DECISIONS.md), the REST contract in [docs/API.md](docs/API.md).

## Architecture rules

1. **One web UI for all hosts.** Every host serves the same static build of the web UI (`web/indigo/`, the active theme)
   (`index.html` + `assets/`, hash routing, no rewrite rules). Do not fork the UI per platform.
2. **One API contract.** All backends implement exactly the REST contract in
   [docs/API.md](docs/API.md). The frontend must not know which backend it talks to.
3. **One data model.** JSON shapes (`FileItem`, `Device`, `ServerInfo`, `StorageInfo`, `Share`,
   `Activity`, `AppSettings`, …) are defined in `web/indigo/src/types/index.ts` and documented in
   `docs/API.md`. Backends mirror them field-for-field (camelCase JSON, ISO-8601 UTC timestamps,
   sizes in bytes, top-level folder id `root`). Item ids are opaque strings; on real hosts they encode
   volume + path, so a move or rename may change an item's id (ADR-11). Clients must refetch, never cache ids.
4. **Platform differences live behind the contract**, never in it. Storage locations, volumes
   and permissions differ per OS; expose them through `/storage` volumes and `readOnly` flags.
5. **Security is enforced server-side.** The UI's access level is informational. Backends must
   authenticate, authorize every request, and confine all paths to shared roots (no traversal).
6. **Extensible platforms.** Adding an OS/device means: a new host app folder (or a target in an
   existing one), a `dist/<os>/` output folder in its build script, an `OsFamily` value if needed, and updates to this file,
   `docs/ARCHITECTURE.md` and `CHANGELOG.md`. No contract changes should be required.

## Conventions

- **Product name:** `Lanova` (capital L only). Package/binary ids: `lanova-<part>` (e.g. `lanova-frontend`, `lanova-desktop`).
- **Default port:** `7468` (configurable; chosen to avoid common conflicts such as 8080/8000/3000/5000/5173); API base path: `/api`.
- **Versioning:** SemVer. Releases go to `dist/<os>/<version>/`. A release version is shared across platforms when the API contract changes.
- **JSON:** camelCase keys; errors are `{ message, details? }` with status 400/401/403/404/409.
- **UI/UX:** consistent across platforms; native host apps only add host controls (start/stop, shared folders, approvals) and must not re-implement the file manager.
- **Text and languages:** no hardcoded user-visible text in any UI. Every string is a translation key in `i18n/locales/<code>/<namespace>.json` (English is the source; Hindi included). Adding a language = adding a folder; see [i18n/README.md](i18n/README.md). Builds fail if a language misses keys.
- **Preferences:** default language English, default theme System (follow the OS), with Light / Dark / System selectable; changes apply instantly and persist.
- **Commits:** Conventional Commits (`feat:`, `fix:`, `docs:`, `refactor:`, `chore:`), one logical change per commit, with a concise subject that describes the actual change.

## Making a change

- Before changing anything, read this guide, the README of the part you change, and `docs/`.
- Never unnecessarily overwrite, remove or duplicate existing functionality, configuration or documentation. Extend; link instead of copying.
- Every change must consider other platforms. A contract or model change requires, in the same change:
  `docs/API.md`, `web/indigo/src/types` + both service implementations (mock and API), and every existing backend.
- Update docs with every change: `CHANGELOG.md` (under *Unreleased*), this guide or [docs/DECISIONS.md](docs/DECISIONS.md) if a rule or decision changes, `docs/ARCHITECTURE.md` for structural changes, and the platform README for setup changes.
- Never commit secrets, `.env` files, keystores or build output (see `.gitignore`).
