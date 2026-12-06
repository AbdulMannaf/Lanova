# Architectural decisions

Decisions that shape every part of Lanova. Add a row when a decision is made or changed, and keep
[CONTRIBUTING.md](../CONTRIBUTING.md) in step with it.

| # | Decision | Reason |
|---|---|---|
| ADR-1 | Single React web UI served by all hosts | Identical UX everywhere, one codebase to maintain |
| ADR-2 | Go backend for Windows/Linux, Kotlin/Ktor for Android | Native performance and filesystem access per platform |
| ADR-3 | Frontend talks only to service interfaces; mock and REST implementations are swappable via `VITE_USE_MOCK_API` | UI can be built and tested before backends exist |
| ADR-4 | Hash routing + relative assets | Hosts serve static files without rewrite rules |
| ADR-5 | Moves/copies validated atomically, conflicts returned as 409 `{ conflicts }` | No partial changes; consistent conflict UX |
| ADR-6 | Desktop host = Go + Wails v2 (system webview GUI) + `net/http`, pure-Go SQLite (PostgreSQL/MySQL optional), frontend embedded with `go:embed`, CLI in the same binary | Approved 2026-11-28: small self-contained builds, strong filesystem/concurrency support |
| ADR-7 | Browser is the only client; Android is a **host** (own web server), never a separate client app | Approved 2026-11-28 |
| ADR-8 | Linux GUI build depends on WebKitGTK (declared by the installer); a separate headless/CLI build has no GUI dependency | Approved 2026-11-28 |
| ADR-9 | Desktop and Android host implementations are independent codebases; they stay compatible through the shared web UI and `docs/API.md` | Approved 2026-11-28 |
| ADR-10 | User/role administration only in the host's native app; file management only in the web UI | Host-level control stays on the host; the browser only manages files |
| ADR-11 | Item ids encode volume + path (opaque, base64url); ids may change on move/rename | Real filesystems have no stable ids; avoids a drifting index |
| ADR-12 | Shares are LAN-only, expiring and revocable; `view` links work without login, other permissions require login | Keeps the Shared feature within the security model |
| ADR-13 | "Device" = authenticated browser session (IP + user agent); disconnect revokes it, block revokes and blocks the IP | Maps the Devices page onto real data |
| ADR-14 | Web auth uses an HttpOnly SameSite=Strict session cookie + CSRF header; CLI/API clients use a Bearer token | Token unreadable by page scripts |
| ADR-15 | Mock services stay as a dev-only mode (`npm run dev:mock`) and are excluded from production builds | UI development without a server; no mock data shipped |
| ADR-16 | App-managed trash is the default; native Recycle Bin / freedesktop Trash is optional, restore shown only where it works | Native restore is unreliable on Windows |
| ADR-17 | First release is `1.0.0`; `dist/<os>/1.0.0/` | Approved 2026-11-28 |
| ADR-18 | One shared i18n folder at the repo root (`i18n/locales/<code>/<namespace>.json` + framework-free runtime) used by every UI; languages discovered from folders | One place to translate; add languages without code changes |
| ADR-19 | Hindi font: bundled Noto Sans Devanagari (OFL) with Devanagari-only `unicode-range` | Works offline on all clients; no cost for other languages |
| ADR-20 | Go errors shown in the desktop window carry translation keys (`internal/uierr`); CLI, logs and pre-window error boxes stay English | Keeps operator output greppable while the GUI is fully translated |
| ADR-21 | Android implements the *current* `docs/API.md` (SSE events, synchronous copy/move); background tasks were added to both hosts together (ADR-24), capabilities and resumable uploads are added to both hosts together later. Flavors `play` (SAF) and `full` (All files access) | Approved 2026-11-29; avoids inventing contract shapes on one host |
| ADR-22 | Web themes: host default `ui.webTheme` (default and fallback `aurora`, then `indigo`), per-browser override via the `lanova_theme` cookie, resolved per page load. Themes reuse `web/indigo/src`; they replace styles and, where needed, whole presentation components via `src/overrides/` | One feature codebase; theme switch never restarts the server or breaks open pages. Amended 2026-11-30 (Aurora default, browser choice, overrides) |
| ADR-23 | Duplicate scans are host-side, in-memory, read-only background jobs (`/duplicates/scans`), polled by the web UI and shown in its task list. Exact = SHA-256; visual = a 128-bit difference hash defined in docs/API.md, identical on both hosts. Deleting always goes through the normal Trash after review | Long scans never block the app and can never delete; no file bytes leave the host |
| ADR-24 | Long file operations (move, copy, trash, delete, empty Trash, extract, compress) are host-side, in-memory background tasks (`/tasks`, 2 slots, per user) with byte/item progress and cancel; the web UI polls them into its task list. Compress writes ZIP, TAR or TAR.GZ (amended 2026-12-06); archives can be listed without extracting; extract rejects paths leaving the target | Large operations never block a request or the UI; one progress model on both hosts |
