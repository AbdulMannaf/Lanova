# Android Host — Implementation Plan (approved 2026-11-29)

Rules: [CONTRIBUTING.md](../../CONTRIBUTING.md), [android/README.md](../../android/README.md).

## Decisions (2026-11-29)

- **Contract:** Android implements `docs/API.md` *as it is today* (synchronous copy/move, SSE `/events`).
  Tasks, a capabilities document and resumable uploads are added later to both hosts together through `docs/API.md`.
- **Real-time:** Server-Sent Events (Ktor SSE), not WebSockets — matches the existing contract and frontend.
- **Flavors:** `play` (SAF-only) and `full` (`MANAGE_EXTERNAL_STORAGE`, sideload).
- **Stack:** Kotlin, Ktor CIO, Compose + Material 3, Room, kotlinx.serialization, coroutines, foreground service,
  WorkManager for maintenance only, Gradle Kotlin DSL. minSdk 26, targetSdk 35.
- **Toolchain:** JDK 21 (installed) + Android command-line tools/SDK in `%LOCALAPPDATA%\Android\Sdk`.

## Stages

1. ✅ **Scaffold** (done 2026-11-29) — install SDK cmdline tools; Gradle project in `android/` with both flavors, signing via
   `keystore.properties`, i18n strings generated from `i18n/locales` (no hardcoded text), icons from `branding/`.
   Build script that runs `npm run build` and bundles `web/indigo/dist` into assets. README.
2. ✅ **Server core** (done 2026-11-29) — foreground service + notification (Stop action), Ktor CIO on 7468, static web UI, `/api`
   skeleton, source-IP filter (loopback/private/link-local → else 403), Host check (421), error format,
   Wi-Fi lock. Native UI: status, port, start/stop/restart, addresses with copy/QR/share, network callback.
3. ✅ **Auth & users** (done 2026-11-29; folder/volume scope pickers move to stage 4) — Room schema + migrations; bcrypt/Argon2id passwords, hashed tokens, HttpOnly cookie +
   CSRF header and Bearer (ADR-14), rate limiting/lockout, `root/root` default with warning; native user/role
   admin using the desktop's permission ids; per-user scopes.
4. ✅ **Storage** (done 2026-11-29; MediaStore fallback not built, see README) — `StorageProvider` abstraction with File and SAF implementations; volumes (internal, picked
   trees, SD/USB with mount/unmount), guided permissions screen, `/storage`, `readOnly`/`protected` flags.
5. ✅ **Files API** (done 2026-11-29) — list, create, rename, copy, move (409 conflicts, ADR-5), upload (streamed, temp + rename),
   download with HTTP range and zip, search, properties, path/URI traversal protection, opaque ids (ADR-11).
6. ✅ **Trash, activity, undo, shares, devices** (done 2026-11-29; MediaStore trash and LAN share links not built, same as desktop for shares) — app-managed trash per volume (+ MediaStore trash on API 30+),
   restore, recent activity with undo, devices = sessions (ADR-13), LAN shares (ADR-12).
7. ✅ **Events, settings, logs** (done 2026-11-29) — SSE `hello`/`heartbeat`/`shutdown`, settings screen, rotating logs + viewer/export,
   backup/restore of app data, boot start (off), battery-optimization guidance. (An update-check section existed briefly and was removed on 2026-11-29; `play` builds update through Google Play.)
8. ✅ **Release & test** (done 2026-11-29; real-device testing still open, see android/README.md) — signed APK/AAB into `dist/android/<version>/`, test matrix from brief §14, docs + CHANGELOG.

Deferred until the contract defines them: background task queue, recovery prompts, capabilities document,
chunked/resumable uploads, directory-size worker, archive create/extract endpoints.
