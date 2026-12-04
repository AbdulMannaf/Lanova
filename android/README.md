# Lanova Android host

Turns an Android device into a Lanova **host**: an embedded server that browsers on the same LAN use to
manage the device's files. Rules: [CONTRIBUTING.md](../CONTRIBUTING.md). Plan: [docs/plans/android-implementation-plan.md](../docs/plans/android-implementation-plan.md).

Status: 1.0.0 feature-complete for the current API contract (stages 1–8). Background tasks, recovery, the capabilities document and resumable uploads wait for the shared contract. Start the server in the app, then open one of the addresses it
shows in a browser and sign in. The first start creates `root` / `root`; the app warns until you change it.
Set up storage in the app's Storage tab, then manage files in the web UI. Each volume keeps its trash in a hidden `.lanova-trash` folder at its root.

## Settings, logs and backup

- Settings live in Room (`settings` table, key `config`, JSON in the desktop's section shape) and are edited in the app's Settings tab.
- Theme: Light / Dark / System (Settings › Appearance) with Lanova's own palette (`ui/Theme.kt`, contrast-checked by `ThemeContrastTest`); no wallpaper colours. There is no in-app update check.
- Logs: `files/logs/lanova.log` (+ `.1` … `.N`) in app-private storage; view and export them from Settings.
- Backup: Settings › Backup writes a JSON file (`format: "lanova-android-backup"`); restoring replaces users, roles and settings and signs everyone out.
- Start server on launch (`server.startOnLaunch`, default on; configs without the key get it): opening the app starts the server unless it already runs.
- Start on boot (`server.startOnBoot`, off by default) uses `BOOT_COMPLETED` (plus vendor `QUICKBOOT_POWERON`) after the first unlock. The receiver starts the service synchronously in `onReceive`, reading the flag from `noBackupFilesDir/start-on-boot` (`config/BootFlag`, rewritten on every config load/save), because Android 12+ only allows the background foreground-service start during the broadcast's short exemption. A broadcast sent with `adb shell am broadcast` gets no exemption, so reboot the device to test it. Some vendors (Xiaomi, Oppo, Huawei, …) also need "autostart" allowed in their battery settings.
- Server addresses have Copy, Open in browser (`ACTION_VIEW`; a toast when no browser exists), QR and Share.

## Storage access

| Volume id | Source | Method | Flavor |
|---|---|---|---|
| `internal` | Shared storage | File (All files access; legacy permissions on Android 8–10) | `full` |
| `sd-<uuid>` | SD card / USB drive | File with All files access, otherwise a SAF grant of the whole drive (Android 10 and below) | both |
| `saf-<id>` | Folder picked in the system picker (also folders on SD/USB on Android 11+) | SAF, persisted URI permission | both |

- Android 11+ refuses SAF grants for the root of shared storage, of SD cards and of USB drives, and for `Download`; pick a folder inside them.
- The MediaStore read-only fallback from the brief is not built: picked folders cover the same media on every device.
- Live updates: `GET /api/events` sends `storage` (`mounted`/`ejected`/`granted`/`revoked`, from `VolumeRegistry` scan diffs, `storage/StorageChanges`) and `files` (`files/FolderWatcher`: folders listed via `/folders/{id}/children` in the last 10 min, max 256, polled every 3 s by signature, coalesced 1 s; polling runs only while the server runs). Events are filtered per user by scope.
- SAF volumes and folders whose drive is not connected are left out of `/api/storage` and the tree until it is mounted again.
- Duplicate scans (`files/DuplicateScans`) read every volume type; SAF files are opened by the document id from the listing, because a path lookup over SAF lists every parent folder. Files in volumes with access lost or ejected are skipped. While a scan is running (not queued or paused) a partial wake lock (`service/ScanWakeLock`, 10 min timeout, renewed every 5) keeps the CPU awake.
- When a removable volume without access is mounted, `service/StoragePrompt` posts a notification and the open app shows a dialog; "Allow access" opens the system picker for that volume (`createOpenDocumentTreeIntent` on API 29+). Readable volumes (full flavor with All files access) never prompt.
- Testing removable media on an emulator: `adb shell sm set-virtual-disk true`, then `adb shell sm partition <disk> public`; eject with `sm unmount <volume>`.

Database: Room (`data/`), schema exported to `app/schemas/` (commit every version). Never enable destructive migration;
add a `Migration` for every version bump.

## Test

```powershell
cd android; .\gradlew.bat testPlayDebugUnitTest   # JVM + Robolectric tests: LAN guards, auth, routes, Room
```

On an emulator, `adb forward tcp:17468 tcp:7468` exposes the server at `http://127.0.0.1:17468` on the computer.

### Test matrix (release 1.0.0, emulators, 2026-11-29)

Both release APKs install on every version below. The `full` release passed the device smoke test on each: sign-in, server info, storage, listing without `Android/data`, folder create, 3 MB upload with a folder path and a Unicode name, checksum-verified download, Range request, rename, trash, restore, activity, permanent delete, devices and sign-out.

| Android | API | Install | Smoke test | Also verified on this version |
|---|---|---|---|---|
| 8.0 | 26 | play + full | 16/16 | legacy storage permissions (no All files access) |
| 11 | 30 | play + full | 16/16 | All files access |
| 13 | 33 | play + full | 16/16 | notification permission |
| 15 | 35 | play + full | 16/16 | SAF folders (internal + SD card), SD eject/remount, cross-volume move, trash over SAF, start on boot after a real reboot, v4→v5 database upgrade, Hindi UI, release (R8) build |

Not covered yet: physical devices and vendor variants (battery managers), long Doze periods, Wi-Fi hotspot and USB tethering
addresses on real hardware, USB OTG drives, browsers other than Chromium, and very large (multi-GB) transfers.

## Environment

| Tool | Version | Notes |
|---|---|---|
| JDK | 17+ (tested with 21) | `JAVA_HOME` or on `PATH` |
| Android SDK | platform 35, build-tools 35.0.0, platform-tools | Android Studio, or the command-line tools in `%LOCALAPPDATA%\Android\Sdk` |
| Node.js | 20+ | builds the web UI and icons |
| Gradle | via wrapper (8.11.1) | no global install needed |

Create `android/local.properties` (git-ignored) pointing at the SDK if `ANDROID_HOME` is not set:

```
sdk.dir=C:/Users/<you>/AppData/Local/Android/Sdk
```

Command-line SDK setup (no Android Studio):

```powershell
sdkmanager --sdk_root="$env:LOCALAPPDATA\Android\Sdk" "platform-tools" "platforms;android-35" "build-tools;35.0.0"
```

## Build

```powershell
android\scripts\build.ps1          # release APK + AAB, both flavors → dist\android\<version>\
android\scripts\build.ps1 -Debug   # debug APKs
```

The script builds every web theme under `web/` that has a `package.json` (`npm ci` + `npm run build`, indigo
first; the build also checks translations), regenerates icons, then runs Gradle. Gradle copies each built
`web/<theme>/dist` (no source maps) into the APK assets under `webui/<theme>/`, and fails only if the default
theme `web/indigo/dist` has not been built. The served theme is chosen in Settings › Appearance › Web interface
theme (`ui.webTheme`, default `aurora`, the host default; each browser can override it in its own Settings via the `lanova_theme` cookie); it applies on the next page load, without restarting the server. Linux/macOS: `android/scripts/build.sh [--debug]`.

Day-to-day: open `android/` in Android Studio, or `cd android; .\gradlew.bat assemblePlayDebug`.

## Flavors

| Flavor | Application id | Storage access | Distribution |
|---|---|---|---|
| `play` | `com.lanova.host` | Storage Access Framework (picked folders, SD/USB trees) | Google Play |
| `full` | `com.lanova.host.full` | adds `MANAGE_EXTERNAL_STORAGE` (All files access) | sideload |

## Signing

Copy `keystore.properties.example` to `keystore.properties` (git-ignored) and fill it in. Without it, release
output is signed with this machine's debug key and named `…-release-localsigned.apk`: it installs for testing but must not be published (updates need one stable key). Never commit keystores.

Create the release key once and keep it (and its passwords) safe outside the repository. Every later update
must be signed with the same key:

```powershell
keytool -genkeypair -keystore C:\keys\lanova-release.jks -alias lanova -keyalg RSA -keysize 4096 -validity 10000
```

Check a signed APK with `apksigner verify --print-certs <apk>` (Android SDK build-tools).
For Google Play, upload the `play` AAB and enrol in Play App Signing; the `full` APK is for sideloading.

## Release process

1. Bump `android/VERSION` (SemVer) and move the CHANGELOG entries from *Unreleased* to the new version.
2. Make sure `android/keystore.properties` points at the release key.
3. `cd android; .\gradlew.bat testPlayDebugUnitTest` must pass.
4. Run `android\scripts\build.ps1` (or `build.sh`). The output in `dist/android/<version>/`:

   | File | Use |
   |---|---|
   | `lanova-android-<v>-play-release.apk` / `.aab` | Google Play build (Storage Access Framework only) |
   | `lanova-android-<v>-full-release.apk` / `.aab` | Sideload build with All files access |

   Without a release key the files are named `…-release-localsigned.*` (debug key, testing only). An `.aab` cannot be installed directly; install the `.apk`. The script replaces earlier output of the same version
   and build type.
5. Smoke-test the signed APK on a device (below) before publishing.

## Version

`android/VERSION` (SemVer) → `versionName`; `versionCode = major·10000 + minor·100 + patch`.

## Text and icons

- Native UI strings: `i18n/locales/<code>/android.json` → generated `res/values[-<code>]/strings.xml` at build time.
  Add a language by adding its folder; `node i18n/scripts/check.mjs` must pass.
- Launcher icons: generated by `node branding/generate.mjs` from `branding/icon.svg`.
