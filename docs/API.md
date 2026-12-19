# Lanova REST API Contract (v1)

**Canonical contract for every Lanova backend** (Go on Windows/Linux, Kotlin/Ktor on Android,
and any future platform). The frontend client is `web/indigo/src/services/api/ApiServices.ts`;
the TypeScript models are in `web/indigo/src/types/index.ts`. Change all three together.

## General

- Base URL: `<page origin>/api`, e.g. `http://192.168.1.5:7468/api`. The web UI derives it from the URL it was opened with (`VITE_API_BASE_URL` only overrides this in development).
- JSON bodies, camelCase keys, ISO-8601 UTC timestamps, sizes in bytes.
- The top-level folder id is the string `root`. Item ids are opaque; on real hosts they encode volume + path, so a move or rename may return a new id (ADR-11). Clients refetch after mutations and never derive meaning from ids. (The mock service keeps ids stable, which is also valid.)
- Cookies are sent (`credentials: 'include'`); backends must enforce authentication and per-device access on every route.
- `204` responses have no body.
- Errors: JSON `{ message, details?: string[] }` with status `400` (invalid), `401`/`403` (forbidden), `404` (not found), `409` (conflict). Move/copy conflicts return `409 { conflicts: MoveConflict[] }`.

## Authentication and access control (implemented by the desktop and Android hosts)

| Method | Path | Body → response |
|---|---|---|
| POST | `/auth/login` | `{ username, password }` → `200 { user: AuthUser, csrfToken }`; `401 { code: "invalid_credentials" }`; `429 { code: "locked", retryAfterSeconds }` |
| POST | `/auth/logout` | → `204` (revokes the session) |
| GET | `/auth/me` | → `200 { user: AuthUser, csrfToken }` or `401` |
| PATCH | `/auth/me` | `{ displayName }` → `200 { user, csrfToken }`; `400 invalid_displayName` (max 80 characters) |
| POST | `/auth/password` | `{ currentPassword, newPassword }` → `204` (other sessions are signed out; this one stays); `400 wrong_password` (counts toward the sign-in lockout) · `400 weak_password` (empty) · `429 locked` |

- `AuthUser = { id, username, displayName, initials, roles: { id, name }[], permissions: string[], accessLevel: AccessLevel, isRoot }`
- **Session:** login sets the `lanova_session` cookie (HttpOnly, SameSite=Strict). It expires after 7 days without use, and logout or an administrator can revoke it. CLI and API clients may send `Authorization: Bearer <token>` instead.
- **CSRF:** every mutating request (POST, PUT, PATCH, DELETE) authenticated by cookie must send the header `X-Lanova-CSRF: <csrfToken>`, or it gets `403 { code: "csrf" }`.
- **Authentication required:** every `/api` route except `/health` and `/auth/login` requires a session, or it gets `401 { code: "unauthenticated" }`.
- **Permission ids** (stable; UIs show translated names): `files.browse`, `files.read`, `files.download`, `files.upload`, `files.create`, `files.rename`, `files.copy`, `files.move`, `files.trash`, `files.deletePermanent`, `files.restore`, `files.archive`, `files.extract`, `files.star`, `devices.manage`, `activity.viewAll`.
  - A missing permission gets `403 { code: "forbidden", permission }`.
  - A path outside the user's allowed folders gets `403 { code: "outside_scope" }`. It is checked after resolving symbolic links and junctions.
- **Media and downloads:** `GET /files/:id/content`, `/files/:id/thumbnail` and `/files/download` are authorized by the session cookie alone, because `<img>`, `<video>` and download links cannot send headers. GET requests never need the CSRF header.
  - `/thumbnail?size=` returns a small preview (see the table below), never the original file of a large image.
  - HTML, SVG and XML content is served with `Content-Security-Policy: sandbox`, so files from disk can never run script in Lanova's origin.
- **`429 locked`** also sends a `Retry-After` header. **`403 forbidden`** includes `permission`.
- **Error body:** `{ message, code?, details? }`. `code` is stable, so UIs translate it; `message` is an English fallback.

## Server (implemented by the desktop and Android hosts)

| Method | Path | Response |
|---|---|---|
| GET | `/health` | `{ status: "ok", version }` (no auth) |
| GET | `/server` | `ServerInfo` (`addresses[].kind` is `localhost` or `ipv4`; `currentUser` is filled once auth lands) |

Requests from outside loopback/private/link-local ranges get `403`; an unknown `Host` header gets `421`.

**`ServerInfo.webThemes`** lists the web interface themes the host packages: `{ available: string[], default: string }`.
- `available` holds theme ids (`web/<theme>/` folder names), the host default first, then alphabetical. `default` is the theme the host operator chose (fallback `aurora`, then `indigo`).
- A browser chooses its own theme with the cookie `lanova_theme=<id>` (`Path=/`, `SameSite=Strict`, not HttpOnly; the web interface's Settings page sets it). The server serves that theme for page loads when it is packaged, otherwise the default. Page responses carry `Vary: Cookie`. Removing the cookie follows the host default again.
- Changing either takes effect on the next page load; the API itself is identical for every theme.

**`ServerInfo.shutdown`**: see [Shutting down the host](#shutting-down-the-host-desktop-host).

**`ServerInfo.client`** tells the UI whether the browser runs on the host itself: `{ ip: string, isHost: boolean, canReveal?: boolean }`.
- `canReveal` is `true` when `isHost` is true and the host can open its file manager (Windows; Linux with a desktop session). **`POST /files/:id/reveal`** (`files.browse`) shows the item in the host's file manager → 204; 403 `not_host` for other browsers, 400 `unsupported` (always on Android).
- The server computes it from the TCP peer address of the request, never from headers the client could forge.
- `isHost` is `true` when that address is:
  - a loopback address (`127.0.0.0/8`, `::1`), or
  - any address assigned to any of the host's network interfaces, IPv4 or IPv6, including interfaces the server doesn't listen on. This covers opening the UI through the host's own LAN IP, and machines with several network adapters.
- IPv4-mapped IPv6 addresses (`::ffff:a.b.c.d`) are normalised first.
- **UI labels:** the web UI shows the localhost address as **"This Device"** when `isHost` is true, and as **"Host Device" (only works on the host)** when it is false.

## Files and folders (implemented by the desktop host on the real filesystem and by the Android host on its volumes)

- **Ids:** `p<base64url(absolute path)>` for files and folders, and `t<n>` for items in the trash. The virtual folder `root` lists the user's top-level locations: every drive for users with all-drive access, otherwise their allowed folders.
- **Android ids:** `p<base64url("volumeId:relative/path")>` (opaque like the desktop ids). Other apps' data (`Android/data`, `Android/obb`) is never listed or served (`403 protected`).
- **Folder counts:** listings do not compute recursive totals (that can be slow). Clients ask for them on demand with `GET /folders/{id}/summary`.

**Folder summary** — **`GET /folders/{id}/summary`** (`files.browse`) counts everything inside a folder, recursively, and is only called when the user asks for it. Returns `FolderSummary` `{ files, folders, size, skipped, partial }`:
- `files` and `folders`: counts of everything below the folder (hidden items included, the folder itself not counted); `size`: total file size in bytes.
- Links are not followed; staged uploads are left out. `skipped` counts entries that could not be read.
- `partial`: `true` when the host stopped after its time limit (2 minutes) or because the request went away; the numbers are then a lower bound.
- The top level (`root`) and files → 400.

**Folder sizes** — **`GET /folders/{id}/sizes`** (`files.browse`) measures a folder for the size map: the same rules as the folder summary, adding every file to the direct child it is in, but **without the time limit**: it runs until the folder is fully measured (a whole drive can take minutes) and stops only when the client disconnects, which is then the only case of `partial: true`. Hosts may measure the direct children in parallel. Returns `FolderSizes` `{ files, folders, size, skipped, partial, items, otherSize, otherCount, measuredAt, cached }`:
- The first five fields are the folder's `FolderSummary`.
- `items`: the direct children as `SizeEntry` `{ id, name, type: "file" | "folder", size, files }` (`size` = everything inside, `files` = how many files that is; 1 for a file), largest first, then by name. Empty folders are listed with size 0.
- At most 500 items; `otherSize` and `otherCount` sum the smaller children left out (0 otherwise).
- The top level (`root`) and files → 400. Clients open a child folder with its `id`.
- `measuredAt`: when the folder was measured (ISO-8601 UTC).
- **Saved maps:** each complete measurement (not `partial`) is kept in the host's memory, per folder, for 24 hours, at most 50 folders (oldest dropped first), and cleared on restart and by every non-GET request (any change made through the API). `?cached=true` returns the saved map at once with `cached: true` when there is one, otherwise measures as usual (`cached: false`). Changes made outside Lanova are not seen by a saved map, so clients that show one measure again in the background (without `cached`) and replace it.
- **Transfers:** `POST /files/move`, `/files/copy`, `/files/delete` and `DELETE /trash` still run synchronously (older clients). The web interface runs these operations, and archive extraction and compression, as background tasks with progress: see "Background tasks".
- **Shares:** `GET /shares` and `/files/shared` return `[]`, and creating a share returns `501 not_implemented`.
- **Error codes:** `invalid_name`, `exists` (409), `invalid_move`, `read_only`, `outside_scope`, `os_denied` (the OS refused access), `trash_unavailable`, `too_large` (413), `not_found`, `conflict` (409 with `conflicts`).


| Method | Path | Body / query → response |
|---|---|---|
| GET | `/folders/:id/children` | → `FileItem[]` |
| GET | `/folders/:id/path` | → `FileItem[]` ancestors, root → folder |
| GET | `/folders/tree` | → `FileItem[]` (folders) |
| POST | `/folders` | `{ name, parentId }` → `FileItem` |
| GET | `/files/:id` | → `FileItem` |
| GET | `/files/:id/content` | raw bytes (preview) |
| GET | `/files/:id/thumbnail` | `?size=` longest edge in px (64–1024, default 320). → a JPEG preview (`files.read`), never upscaled, aspect kept; hosts may return a small original image unchanged when it already fits. Images are decoded by the host; other types (videos, PDFs, documents, audio cover art) get previews where the host has a thumbnailer (desktop: the Windows Shell thumbnail handlers, or `ffmpeg` on `PATH` for videos, cover art and HEIC photos; Android: the system thumbnail utilities). `Cache-Control: private, max-age=300`; the desktop host also sends an `ETag` (304 on `If-None-Match`). Folders → 400; nothing to show → `404 { code: "not_found", message: "No preview for this item." }`. Works for trash ids too. |
| PATCH | `/files/:id` | `{ name }` |
| POST | `/files/delete` | `{ ids, permanent }` |
| POST | `/files/validate-move` | `{ itemIds, destinationFolderId, mode: 'move'\|'copy' }` → `MoveValidation` |
| POST | `/files/move` | `{ itemIds, destinationFolderId, resolution? }` (atomic) |
| POST | `/files/copy` | `{ itemIds, destinationFolderId, resolution? }` → `FileItem[]` |
| POST | `/files/:id/duplicate` | → `FileItem` |
| POST | `/files/star` | `{ ids, starred }` |
| POST | `/files/upload` | multipart: `parentId`, `files` (filename = relative path for folder uploads) → `FileItem[]`. Kept for simple clients; the web UI uses chunked uploads (below). Android refuses bodies over 64 MiB (413 `too_large`) |
| GET | `/files/download?ids=a,b` | file stream, or zip for several items/folders |
| GET | `/search?q=&folderId=&global=&kinds=&date=&limit=` | → `FileItem[]` |
| GET | `/files/recent?limit=` · `/files/starred` · `/files/shared` | → `FileItem[]` |

`resolution` is `'replace' | 'keepBoth' | 'rename'`.
- Copying an item into the folder it is already in is a conflict with itself: `{ itemId, name, existingId: itemId, self: true }`. `replace` cannot resolve it (400 "An item cannot replace itself.").
- `rename` takes `names: { [itemId]: newName }` (move, copy, and the `move`/`copy` tasks): conflicting items are written under the new name. An invalid name → 400 `invalid_name`; a name that is also taken → 409 with `conflicts`.

### Per-item choices (desktop and Android hosts)

Move, copy and the `move`/`copy` tasks also take `items: { [itemId]: ItemChoice }`, one answer per clashing item, instead of one `resolution` for all:

`ItemChoice` = `{ action: 'replace' | 'rename' | 'merge', name?, files? }`
- `replace`: the item already there goes to Trash (needs `files.trash`, else 403); never an item's clash with itself.
- `rename`: placed under `name`, checked like `resolution: "rename"` (valid, free, not used twice).
- `merge`: only a folder into an existing folder of the same name (else 400 `invalid_move`). Free names go straight in, folders on both sides are merged recursively, and clashing files follow `files: { [relativePath]: { action: 'replace' | 'rename' | 'skip', name? } }` (path relative to the merged folder, `/`-separated; `rename` keeps the file in its folder under `name`, or `name (2)` if that is taken by then). Unanswered clashes inside a merge keep both (`name (2)`). After a move, emptied source folders are removed; folders that still hold skipped files stay.
- A clashing item without a choice follows `resolution`; with no `resolution` it is still a 409 conflict, so nothing changes. A skipped item is simply left out of `itemIds`.

The web UI asks about each clash one by one (merge, rename or skip for folders; replace, keep both or skip for files, with "do the same for the rest"), walks merged folders to ask about the files inside, and compares files kept next to one of the same size with `GET /files/{id}/hash` on both; an exact copy can be skipped, transferred anyway, or (move) left in place while the moved one goes to Trash.

## Host paths (desktop and Android hosts)

Real paths on the host, in its own format, for "Copy path" and typed paths. Ids stay opaque: clients never build or parse paths to get an id.

| Method | Path | Description |
|---|---|---|
| POST | `/files/paths` | `{ ids: string[] }` (1 to 1000) → `{ paths: string[] }` in the same order. `files.browse`. Windows: `C:\Users\me\Report.pdf`; Linux: `/home/me/Report.pdf`; Android: the volume's mount path plus the relative path (`/storage/emulated/0/DCIM/a.jpg`; SAF volumes outside shared storage use their document tree, `authority/docId/…`). An id outside the user's locations fails like any other request (403 `outside_scope`); `root` and trash ids are 400. |
| POST | `/files/resolve-path` | `{ path }` → `FileItem` at that path. `files.browse`. Surrounding spaces and quotes and a trailing separator are ignored; Windows also accepts `/` and `C:` for the drive root. 400 `invalid_path` for an empty or relative path (desktop); 404 `not_found` when nothing exists there **or** it is outside the user's locations, so the answer never reveals what exists elsewhere. |

The web UI shows the host path in the path box and tries it before the older name-based form (`/Documents/Reports`, relative names), which keeps working.

## Video streaming

A video the browser cannot play (AVI, WMV, MKV or HEVC in many browsers) is converted by the host while it is watched. Nothing is stored on the host; the conversion stops when the client stops reading. Both routes need `files.read` and, like `/content`, are authorized by the session cookie alone (a `<video>` element cannot send headers).

| Method | Path | Body / query → response |
|---|---|---|
| GET | `/files/:id/stream/info` | → `VideoStreamInfo { duration, videoCodec, audioCodec }` (seconds; ffmpeg codec names such as `hevc`, `h264`, `ac3`). |
| GET | `/files/:id/stream` | `?start=` seconds (default 0) → `video/mp4` (fragmented MP4, H.264 + AAC) from that point, sent while it is produced: no `Content-Length`, no Range (`Accept-Ranges: none`), `Cache-Control: no-store`. To seek outside what has arrived, the client requests the stream again with a new `start` and adds `start` to the player's time. |

H.264 video and AAC audio are copied, anything else is encoded (H.264 at most 1920 px wide, AAC stereo), so H.264 in an unsupported container costs almost nothing. Errors: no converter on this host → `501 not_supported` (the desktop host needs `ffmpeg` on `PATH`; the Android host has none); no video stream → `400 no_video`; three conversions already running on the host → `409 too_many_streams`; a trashed item → `400 invalid`. The web UI first plays the original file and asks for the stream only when the browser reports an error or a video without a picture; with `501` it shows that the format cannot be played.

## Chunked uploads (desktop and Android hosts)

Large files are uploaded in chunks, so no request holds a whole file and the host checks space before any byte is sent. All routes need `files.upload`; a session belongs to the user who created it.

**`POST /uploads`** `{ parentId, files: [{ name, size, replace? }] }` → 201 `{ chunkSize, uploads: [UploadSession] }`
- `name` may be a relative path (`a/b/c.txt`) for folder uploads; every segment is validated. Missing folders are created when the file is finalized; existing ones are used (merged).
- `replace: true` (needs `files.trash`, else 403): when the file is finalized, a **file** already at that name is moved to Trash and the upload takes its name. A folder is never replaced; the upload then gets `name (2)`. Without `replace` a taken name always gets `name (2)`.
- The whole batch is checked before anything is created: folder writable, valid names, the host's per-file limit (413 `too_large`), and free space (507 `insufficient_storage`, with `requiredBytes` and `availableBytes`). Free space counts the bytes still expected by the user's other open sessions on the same volume, and on Android the staging space as well.
- `chunkSize` is the largest chunk the host accepts (8 MiB).

`UploadSession` = `{ id, name, size, received, state, finalized, item?, code?, message? }`
- `state` is `uploading` → `finalizing` → `done`, or `failed`. `received` counts bytes the host has written to its staging file; `finalized` counts bytes already moved into place.
- `item` (a `FileItem`) is present only when `state` is `done`: the file exists under its final name.

**`PUT /uploads/{id}?offset=N`** raw body (`application/octet-stream`, at most `chunkSize`) → `UploadSession`
- `offset` must equal `received`, otherwise 409 `{ code: "offset_mismatch", received }`, so a client can resume after a lost response. Bytes past `size` are rejected (400).

**`POST /uploads/{id}/complete`** → `UploadSession`
- Needs `received == size`. Moves the staged file into the folder (a name that is taken gets `name (2)`, or is replaced with `replace`), creates missing folders and records activity `upload`.
- The response may already be `done` (desktop: a rename), or `finalizing` (Android: a copy from staging). Clients poll **`GET /uploads/{id}`** until `done` or `failed`.

**`DELETE /uploads/{id}`** cancels a session and removes its staged data (204). During finalizing it stops the copy and removes the partial file; finished uploads are not affected.

The web UI sends the files of one selection one after another, each in its own requests, and reports the batch as a whole: one result for all files, which lists any file that failed.

**Resuming (web UI).** A lost connection never fails an upload: the client shows "Waiting for connection", retries with growing pauses (at most 15 s, at once when the browser is back online) and continues from `received`. A lost response to `complete` is checked with `GET /uploads/{id}` before it is sent again. The client keeps unfinished sessions in the browser (`localStorage`: session id, destination, name, size, modification time); after the page was closed or reloaded it asks `GET /uploads/{id}` which ones the host still has and offers to continue them: the user picks the same files again, matched by name and size (some phone browsers do not report the real modification time). Cancelling, a failed file or "Discard" deletes the session.

Before sending, the web UI lists the destination and asks about names that are taken: a folder can be merged, renamed or skipped; a file replaced (`replace`), kept under a new name, or skipped, each with "do the same for the rest". A file kept next to an existing file **of the same size** is hashed in the browser (SHA-256, read in slices in a worker; `crypto.subtle` is unavailable on plain-HTTP pages) while the host hashes its file (`GET /files/{id}/hash`); an exact copy can then be skipped before any byte is sent.

## File hash (desktop and Android hosts)

**`GET /files/{id}/hash`** (`files.read`) → `{ sha256, size }`: the SHA-256 of a file as lowercase hex, read in full on each request (not cached). 400 `not_file` for a folder. Closing the request stops the read.

Sessions live in memory. They expire after 24 hours without activity (so an upload can be continued after the browser was closed), and are removed when the host stops; staged data never appears in folder listings. Finished sessions are kept for 10 minutes so a client can read the result.

## Shortcuts and links (desktop and Android hosts)

**`GET /files/{id}/link-target`** (`files.browse`) resolves a shortcut so the web UI can open what it points to. Nothing is opened on the host.
- Kinds: `symlink` (a symbolic link, junction or Windows directory link), `lnk` (Windows shell link; the local target path from its LinkInfo or relative-path data), `url` (an `[InternetShortcut]` file, `URL=`), `desktop` (a freedesktop `.desktop` file with `Type=Link`, `URL=`). `.lnk`, `.url` and `.desktop` are parsed on every host, whatever its OS. A `.desktop` file of another type is not a shortcut.
- 200 `{ kind, target: FileItem | null, url: string | null }`:
  - A `file:` URL or a path becomes `target`, the item at that path. `~` and environment variables are not expanded; relative targets are resolved against the shortcut's folder.
  - An `http:` or `https:` URL (kinds `url` and `desktop`) is returned as `url` with `target` `null`; the web UI asks before opening it in a new tab. Other schemes are `unsupported`.
- The target is checked exactly like any other path of the request: it must be inside the user's locations (after following every link on the way), not in a protected tree, and readable. Otherwise 403 `{ code: "outside" }`, without revealing whether or where it exists.
- 404 `{ code: "not_link" }` when the item is not a shortcut (or cannot be parsed), 404 `{ code: "target_missing" }` when the target is inside the user's locations but does not exist, 400 `{ code: "unsupported" }` for other URL schemes. Shortcut files larger than 1 MiB are `not_link`.
- Android: `symlink` only where the storage exposes links (All-files access); SAF storage has none.

## File type and editing (desktop and Android hosts)

**`GET /files/{id}/type`** (`files.browse`) returns `FileTypeInfo` `{ mimeType, detectedExtension, extensionMatches, editable, text }`.
- The type comes from the file's first 4096 bytes, never from its extension. The extension is only compared with it.
- The signature table is the same on both hosts: `desktop/internal/files/sniff.go` and `android/.../files/FileSniffer.kt`. It covers images, ISO media (MP4/MOV/HEIC/AVIF/3GP/M4A), PDF, ZIP and its containers (docx, xlsx, epub, apk…), archives, audio/video, SQLite, executables and fonts.
- Text is valid UTF-8 (a BOM is allowed) without NUL bytes, or UTF-16 with a BOM. It is reported as `text/plain`, `image/svg+xml` or `text/html`.
- `extensionMatches` is `false` in two cases: a known binary signature whose extensions don't include the file's extension, or text named like a binary format (`.png`, `.pdf`, …). Unknown binary data always matches.
- `detectedExtension` is the extension to suggest, or `null`.
- `editable` = text, at most 5 MiB, the user has `files.upload`, and the file can be modified.

**`PUT /files/{id}/content`** (`files.upload`) has a raw body, which becomes the new file content (at most 5 MiB, otherwise 413 `too_large`).
- Optional header `X-Lanova-Base-Modified: <modifiedAt the client loaded>`. If the file changed since (compared to the second), the response is 409 `{ code: "modified" }` and nothing is written.
- Desktop hosts write to a temporary file and rename it over the original. Android does the same on normal folders and rewrites in place on SAF storage.
- Returns the updated `FileItem` and records activity `edit`, which cannot be undone.

## Shutting down the host (desktop host)

An admin can have the host device shut down once its pending work is done. It is off unless the host operator enables "Allow shutting down this device from the browser" in the host app's Settings (desktop: `allowRemoteShutdown`, default `false`).

**`ServerInfo.shutdown`** `{ available: boolean, pending: ShutdownState | null }`. `available` is `true` when the setting is on, the user's role is `admin`, and the host can power off (Windows; Linux with `systemctl` or `shutdown`). Android hosts always send `available: false` (no permission to power off without root).

| Route | Result |
|---|---|
| `GET /host/shutdown` | `ShutdownState \| null` |
| `POST /host/shutdown` `{ afterTasks: boolean }` | `202 ShutdownState`. 403 `forbidden` unless `available` for this user, 409 `already_scheduled`. |
| `DELETE /host/shutdown` | `204`; cancels a pending shutdown (also the operating system's countdown when it has started). 404 when none is pending. Any admin may cancel. |

- **`ShutdownState`** `{ afterTasks, requestedBy, requestedAt, startsAt }`. `startsAt` is `null` while waiting for tasks, then the time the power-off begins.
- With `afterTasks`, the host waits until no background task (`/tasks`) and no duplicate scan of any user is queued, running or paused, and no chunked upload has received data for 2 minutes. Then, and immediately without `afterTasks`, it starts a 60-second countdown (`startsAt` = now + 60 s): Windows `shutdown /s /t 60`, Linux `shutdown -h +1` (or `systemctl poweroff` after 60 s). Connected browsers get a `hostShutdown` server event (`ShutdownState | null`) at each state change (the existing `shutdown` event still means the server is stopping).
- The web UI waits for its own uploads and downloads to finish before it sends the request.
- The request and its cancellation are recorded in the host's log and activity (`shutdown`).

## Duplicate scans (desktop and Android hosts)

Background jobs that find duplicate files, empty files and folders, or large files, below a folder or volume. They never change files: deleting uses `POST /files/delete` after the user reviewed the result. All routes need `files.read`, and each user sees only their own scans.

| Route | Result |
|---|---|
| `POST /duplicates/scans` `{ folderIds: string[], mode: "exact" \| "visual" \| "empty" \| "large", empty?: ("files" \| "folders")[], minSize?: number }` | `202 DuplicateScan`. `empty` applies to mode `empty` only (default both; 400 when empty or unknown) and is ignored for other modes. `minSize` (bytes) applies to mode `large` only: required, an integer from 1 MiB (1 048 576) to 1 TiB (1 099 511 627 776), otherwise 400 `invalid`; ignored for other modes. 1 to 20 folders or drives; `["root"]` = every location of the user. Folders inside another chosen folder are scanned once. The older `{ folderId }` (one id) is still accepted. |
| `GET /duplicates/scans` | `DuplicateScan[]`, newest first |
| `GET /duplicates/scans/{id}` | `{ scan: DuplicateScan, groups: DuplicateGroup[] }`; `groups` is empty until `done` |
| `POST /duplicates/scans/{id}/{pause\|resume\|cancel}` | `200 DuplicateScan`; 409 `invalid_state` when the action does not apply |
| `DELETE /duplicates/scans/{id}` | `204`; cancels it first when active |

- **`DuplicateScan`** `{ id, folderIds, folderNames, folderId, folderName, mode, empty, minSize, status, phase, processed, total, filesFound, skipped, groupCount, duplicateCount, reclaimableBytes, truncated, startedAt, finishedAt, error }`
  - `folderIds` / `folderNames`: the scanned folders as requested (`["root"]` / `[""]` for every location). `folderId` and `folderName` repeat the first one, for older clients.
  - `status`: `queued`, `running`, `paused`, `done`, `cancelled` or `error`. At most 2 scans run at a time; others are `queued`. A paused scan gives its slot back and is `queued` again after `resume` until one is free.
  - `phase`: `listing` (`total` is 0: unknown), `hashing`, `comparing`. `processed` / `total` count files of the current phase.
  - `skipped`: files and folders that could not be read or decoded. `truncated`: a limit below was reached.
  - `empty`: what an `empty` scan looks for (`["files"]`, `["folders"]` or both); `null` for other modes.
  - `minSize`: the smallest size in bytes a `large` scan lists; `null` for other modes.
  - `finishedAt` and `error` are `null` when they do not apply.
- **`DuplicateGroup`** `{ id, kind: "exact" | "visual" | "emptyFile" | "emptyFolder" | "largeFile", items: DuplicateItem[] }`. Items are sorted best first (visual: most pixels, then largest; exact: oldest modification time).
- **`DuplicateItem`** = `FileItem` plus `similarity` (0-100 compared with the first item), `width`, `height` (`null` for exact scans) and `exactSet` (a number shared by byte-identical items of the group, `null` when the item has no identical twin).
  - `kind` is `exact` only when every item of the group is byte-identical.
- **Listing:** recursive, inside the user's locations. Links and junctions, Lanova's trash, hidden or dot entries, protected trees and empty files are skipped. Two hard links to one file count once.
- **`exact`:** files of equal size, then SHA-256 of the first 64 KiB, then SHA-256 of the whole content. Names and dates are ignored.
- **`visual`:** images the host can decode (both: JPEG, PNG, GIF first frame, WebP, BMP; desktop also TIFF; Android also HEIC/AVIF where the device supports it). Images above 100 megapixels are skipped.
  - EXIF orientation is applied, transparency is flattened on white, and the image is box-averaged to grey (0.299 R + 0.587 G + 0.114 B).
  - Fingerprint: 128 bits = 64 horizontal differences on a 9x8 grid + 64 vertical differences on an 8x9 grid; a bit is 1 when the next cell is darker by more than 2.
  - Images whose 9x8 grid spans less than 12 grey levels (nearly uniform) are not compared.
  - Two images match when at most 12 of the 128 bits differ, the aspect ratios differ by at most 6 %, and each mean colour channel differs by at most 28. `similarity = round(100 * (1 - differing / 128))`.
  - Every member of a group matches its first item directly (no chains of "similar to similar").
- **Limits:** 500 000 listed files, 20 000 images, 2 000 groups (most reclaimable space first). Scans live in memory: they are lost when the host app closes, finished ones are dropped after 24 h or when a user has more than 10.
- `GET /duplicates/scans/{id}` re-checks every item against the user's current locations and the disk: items that are gone or changed since the scan (size or modification time) are left out, and so are groups with fewer than 2 items. When the first item of a visual group is gone, the rest is compared with the new first item.
- **`empty`:** finds empty files (size 0) and empty folders, to clean them up. Results: at most one group of kind `emptyFile` and one of kind `emptyFolder` (only those asked for), each with 1 or more items sorted by location, then name. Items have `similarity` 100, `width` / `height` / `exactSet` `null`.
  - A folder is empty when nothing below it is a file, link or junction (hidden and dot entries count as content); only the topmost empty folder of a branch is listed. The chosen folders and the locations themselves are never listed.
  - Lanova's trash, links, junctions and protected trees are not entered; hidden and dot files are not listed as empty files.
  - `phase` is always `listing`; `filesFound` counts listed files and folders, `groupCount` the groups, `duplicateCount` the items found, `reclaimableBytes` is 0. Limit: 10 000 items per kind (`truncated`).
  - `GET /duplicates/scans/{id}` keeps only items that still exist and are still empty; a group stays while it has at least 1 item.
- **`large`:** finds files of at least `minSize` bytes, to see what takes up space. Result: at most one group of kind `largeFile` (id `large`) with 1 or more items sorted by size, largest first, then location and name. Items have `similarity` 100, `width` / `height` / `exactSet` `null`.
  - Listing as above (hidden and dot files, links, junctions, Lanova's trash and protected trees are left out; two hard links to one file count once).
  - `phase` is always `listing`; `filesFound` counts listed files, `groupCount` the groups (0 or 1), `duplicateCount` the items found, `reclaimableBytes` their total size. Limit: the 10 000 largest files (`truncated`).
  - `GET /duplicates/scans/{id}` keeps only items that still exist unchanged (size and modification time); the group stays while it has at least 1 item.
- Progress is polled (about once a second while a scan is active).

## Background tasks (desktop and Android hosts)

Long file operations run on the host as tasks, so the browser can keep working and show real progress. Each user sees only their own tasks; they live in memory (lost when the host app closes). Finished tasks stay listed until the user deletes them (`DELETE /tasks/{id}`, the web UI's Clear) or the host stops; only the oldest finished ones beyond 500 per user are dropped. At most 2 run at once per host; the rest are `queued`.

| Route | Result |
|---|---|
| `POST /tasks` `{ type, ...params }` | `202 Task`, or the usual 400/403/404/409 errors when the request is wrong before anything starts |
| `GET /tasks` | `Task[]`, newest first |
| `GET /tasks/{id}` | `Task` (404 for another user's task) |
| `POST /tasks/{id}/cancel` | `200 Task`; 409 `invalid_state` when it already finished |
| `DELETE /tasks/{id}` | `204`; cancels it first when active |

**Types** (permissions as for the matching synchronous route):

| `type` | Params | Progress unit | Notes |
|---|---|---|---|
| `move` | `{ itemIds, destinationFolderId, resolution? }` | bytes (items when everything is a same-volume rename) | Clients call `POST /files/validate-move` first, as today. A conflict that appears meanwhile ends the task with `errorCode: "conflict"`. |
| `copy` | same | bytes | `files.copy` |
| `trash` | `{ ids }` | items | `files.trash` |
| `delete` | `{ ids }` | items | permanent; `files.deletePermanent`; accepts trash ids like `/files/delete` |
| `emptyTrash` | `{}` | items | `files.deletePermanent` |
| `extract` | `{ itemId, destinationFolderId?, name? }` | bytes (uncompressed) | `files.extract`. Into a new folder named after the archive (made unique) in `destinationFolderId`, default the archive's folder. With `name`, that exact folder name is used instead: taken → 409 at creation with `conflicts: [{ itemId: archiveId, name, existingId }]`, invalid → 400. |
| `compress` | `{ itemIds, destinationFolderId?, name, format?, level? }` | bytes (of the sources) | `files.archive`. `format` is `zip` (default), `tar` or `tgz`; `level` is `store`, `fast`, `normal` (default) or `max` and applies to `zip` and `tgz` (TAR is never compressed); any other value of either → 400. Writes an archive named `name` (the format's extension `.zip`, `.tar` or `.tar.gz` added when missing, made unique) in `destinationFolderId`, default the first item's folder. Folders are added recursively; links are skipped. |

**`Task`** `{ id, type, status, name, processed, total, unit, startedAt, finishedAt, error, errorCode, resultIds }`
- `status`: `queued`, `running`, `done`, `cancelled` or `error`. `name` describes it ("3 items", the archive name…). `total` is 0 while unknown.
- `resultIds`: ids of the new items when `done` (moved/copied items, the extracted folder, the archive); `[]` otherwise.
- `error` is a message, `errorCode` a stable code (`conflict`, `read_only`, `outside_scope`, `protected`, `not_found`, `os_denied`, `no_space`, `unsupported_archive`, `bad_archive`, `internal`); both `null` when there is none, including a task the user cancelled.
- **Cancel** stops between items or between 1 MiB blocks. What was finished stays done (moved items stay moved); a file being written is removed. Trash, delete and empty trash can't be undone by cancelling.
- Every finished item is recorded in the activity log as with the synchronous routes, and live `files` events follow from the folder watcher.

**Archives**
- Extract reads `.zip`, `.tar`, `.tar.gz` / `.tgz` and single-file `.gz`; other types → 400 `unsupported_archive`.
- Entry names are cleaned: absolute paths, drive letters, `..` and names that would leave the target folder are refused (`bad_archive`), links and special files inside archives are skipped, and the sum of the declared sizes must fit in the free space (`no_space`).
- Compression levels map to deflate: `store` = none, `fast` = 1, `normal` = the library default, `max` = 9. With `store` the desktop host writes ZIP entries with the Store method; Android writes deflate at level 0 (also uncompressed, readable everywhere).
- Compress writes ZIP (deflate, UTF-8 names), TAR (POSIX ustar with PAX records for long or non-ASCII names) or TAR.GZ (the same TAR, gzip-compressed).

**Archive contents** — **`GET /files/{id}/archive?limit=`** (`files.read`) lists an archive without extracting it. Supported: `.zip`, `.tar`, `.tar.gz` / `.tgz` and single-file `.gz`; folders, other types and unreadable archives → 400.
Returns `ArchiveListing` `{ format, entries, files, folders, size, truncated }`:
- `format`: `zip`, `tar`, `tgz` or `gz`.
- `entries`: `[{ path, type, size, modifiedAt? }]` in archive order; `path` uses `/`, `type` is `file` or `folder`, `size` is the uncompressed size in bytes. Names are cleaned as for extract; links and special files are left out.
- `files`, `folders`, `size`: totals over the whole archive (folders counted only where the archive has folder entries).
- `truncated`: `true` when more than `limit` entries exist (default and maximum 5000); only the first `limit` are returned.

## Protected locations (desktop host)

Destructive or modifying operations are refused with `403 { code: "protected", message }`, for every user including root, and also for direct API requests:
- **Drive, volume and mount-point roots** (`C:\`, `D:\`, `/`, `/media/usb`…) and the user's top-level folders cannot be renamed, moved, trashed or deleted.
- **System folders and their contents** are read-only: no rename, move, trash, delete, upload, new folder, or copy or move into them. These are separate lists per OS:
  - **Windows:** `%SystemRoot%`, `Program Files`, `Program Files (x86)`, `ProgramData`, `Recovery`, `System Volume Information`, `$Recycle.Bin`, `Boot`, `Documents and Settings`, and `pagefile.sys`, `hiberfil.sys`, `swapfile.sys` on any drive.
  - **Linux:** `/bin`, `/boot`, `/dev`, `/etc`, `/lib*`, `/proc`, `/root`, `/run`, `/sbin`, `/snap`, `/sys`, `/usr`, `/var`, `/lost+found`.
- **Container folders** can't themselves be renamed, moved or deleted, but their contents can be changed. On Windows these are `Users`, each user profile folder (`Users\<name>`) and the `Users\Public` folder. On Linux they are `/home`, each `/home/<user>`, `/media`, `/mnt` and `/opt`.
- Lanova's own data folder is protected the same way.

Items carry `protected: "item" | "tree"` when restricted (absent otherwise), so UIs can disable actions in advance:
- `"item"`: this item cannot be renamed, moved or deleted.
- `"tree"`: nothing in it can be modified.

## Live server events

`GET /events`: a Server-Sent Events stream (`text/event-stream`, cookie auth).

- **Events:** `hello` (on connect), `heartbeat` (every 15 s), and `shutdown` (sent right before the server stops, after which the stream closes).
- **Online status:** clients show the server offline when the stream ends or errors, and online again when `EventSource` reconnects. Browsers retry automatically every 3 s.
- **`storage`** `{ "change": "mounted" | "ejected" | "granted" | "revoked", "volumeId": string, "name": string }`: a volume (USB drive, SD card, network drive) was connected or removed, or access to one was granted or revoked (Android storage permissions). `volumeId` is the volume's `id` in `GET /storage`; each user only receives events for volumes they can open. Clients refetch `/storage`, the folder tree and open folders, and tell the user.
- **`files`** `{ "folderIds": string[] }`: the direct contents of these folders changed, through the API or outside Lanova (another program on the host, a phone's camera, a sync tool). Clients refetch the folders they show and tell the user when an open folder changed by something other than their own action.
  - Scope: the server watches only folders that a client listed (`GET /folders/{id}/children`) in the last 10 minutes, at most 256, by polling a cheap signature (entry names, sizes and modification times) every 3 s. Changes are coalesced.
  - Each stream only receives ids inside that user's accessible locations.
- **Disconnected storage is hidden:** `GET /storage` volumes, the folder tree and the root listing omit volumes and granted folders whose device is not connected; they reappear when it is connected again.

## Recent activity (current user)

| Method | Path | Response |
|---|---|---|
| GET | `/activity/mine?limit=` | `UserActivity[]`, newest first |
| POST | `/activity/{id}/undo` | `204`; or `409 { code: "undo_unavailable" \| "undo_conflict" }` |

- `UserActivity = { id, type, itemName, itemType: "file" | "folder", location, timestamp, device, details?, undo: { available: boolean, reason?: string } }`
- `type` is one of: `upload`, `download`, `rename`, `move`, `copy`, `create_folder`, `trash`, `delete_permanent`, `restore`.
- **What can be undone:**
  - rename: renamed back
  - move: moved back
  - copy and upload: the new item goes to the trash
  - create_folder: the folder goes to the trash, if it is still empty
  - trash: the item is restored
- **What cannot:** permanent delete, download, restore, items changed since, and actions already undone.
- `undo.reason` is one of: `irreversible`, `already_undone`, `changed`, `missing`, `not_owner`, `forbidden`. `forbidden` means the user lacks the permission the undo needs, or the location is protected or outside their folders.

## Trash

| Method | Path | Body → response |
|---|---|---|
| GET | `/trash` | → `FileItem[]` |
| DELETE | `/trash` | → number of items removed |
| GET | `/trash/locations` | → `{ paths: string[] }`: host folders where the user's trashed items are stored (desktop: the app trash folder; Android: `<volume>/.lanova-trash`) |
| POST | `/trash/:id/restore` | → `{ restoredToRoot: boolean }` |
| POST | `/trash/restore` | `{ ids }` → `{ restoredToRoot: number }` |
| GET | `/trash/:id/children` | → `FileItem[]`: the contents of a trashed folder (or of a folder inside one), for preview. `files.browse`, owner only (root: any), original location inside the user's locations. 400 for a file. |
| GET | `/files/:trashId/content` | the trashed file's bytes (`files.read`), like the content of any file: same headers, MIME type from the original name, Range support. Folders → 400. Only for the user who trashed it (root: any) and inside their locations. Thumbnails (`/files/:trashId/thumbnail`) work the same way. |

**Items inside a trashed folder** get ids of the form `t<n>.<base64url(relative path)>` (opaque to clients, like every id), with `isTrashed: true`, `parentId` = the id of the folder they are in, and `location` = the original location of that folder. They work with `GET /files/:id`, `/content`, `/thumbnail` and `/trash/:id/children`, and nothing else: restore, delete and download act on the whole trashed item.
- Hosts never follow links inside the trash and reject relative paths that are empty, absolute, contain `..` or point outside the trashed item (400 `invalid_id`).
- Listings skip nothing but links: hidden files are shown, because the user is reviewing what they deleted.

## Devices, storage, activity, shares

| Method | Path | Body → response |
|---|---|---|
| GET | `/devices` · `/devices/:id` | → `Device[]` · `Device` |
| POST | `/devices/:id/disconnect` · `/block` · `/unblock` | |
| PATCH | `/devices/:id` | `{ accessLevel }` |
| GET | `/storage` | → `StorageInfo` |
| GET | `/server` | → `ServerInfo` |
| GET | `/activity?limit=` | → `Activity[]` |
| GET | `/shares` | → `Share[]` |
| POST | `/shares` | `{ itemId, permission, expiresInDays }` → `Share` |
| PATCH | `/shares/:id` | `{ permission?, status? }` |
| DELETE | `/shares/:id` | |

Public share links are `http://<host>:<port>/s/:token` (served outside `/api`).

Settings are stored per browser (`localStorage`) and have no API route.
