# Changelog

All notable changes to Lanova (all platforms). Format: [Keep a Changelog](https://keepachangelog.com/), versions: SemVer.
Tag entries with the platform: **[frontend]**, **[desktop]**, **[android]**, **[docs]**, **[all]**.

## [Unreleased]

### Changed (1.1.0 line)
- **Size map:** the page header puts the title on the first row and the buttons on the second, so it no longer breaks on phones, and the folder path stays at the top while scrolling. Both hosts keep finished measurements in memory (24 hours, 50 folders, cleared by any change made through Lanova), so opening a folder measured before shows its map at once with when it was measured; it is measured again in the background and updated if anything changed (`GET /folders/{id}/sizes?cached=true`, `measuredAt`, `cached`).
- **Size map from the context menu:** "Open in size map" on a folder, and "Size map of this folder" on a folder's empty space.
- **Size map from the context menu:** "Open in size map" on a folder, and "Size map of this folder" on a folder's empty space.
- **Size map colours:** folders no longer all share one colour; they take turns through five colours (unused by file types) so neighbouring folders stand apart. A colour key under the map lists the kinds shown, largest first.
- **Volume cards:** clicking anywhere on a volume card above the line opens it (an arrow at the top right shows this); the Open button is gone. "Open in Drop Zone" is replaced by an "Open in" menu with Drop Zone and Size map, next to Clean up.
- **Upload as one archive:** after choosing a folder or several files to upload (or dropping them), a dialog offers to send them as they are, as before, or packed into one ZIP, TAR or TAR.GZ file with a chosen name and compression level. The files are uploaded into a temporary folder, compressed on the host with the existing background task and the temporary folder is removed afterwards; no API change. Gallery album uploads are unchanged.
- **Videos the browser cannot play** (AVI, WMV, some MKV and HEVC files) play anyway on the desktop host: it converts them with ffmpeg while they are watched, and seeking anywhere works. Nothing is stored on the host. Needs ffmpeg installed; the Android host cannot convert and still offers the download.
- **Size map:** a new page under Clean up shows what takes up the space in a drive or folder as a treemap, each block as large as the space it uses, with the same items listed by size below. Click a folder to look inside it, or a file to show it in Files. Hosts measure the folder with the new `GET /folders/{id}/sizes`.
- **Resumable uploads:** a lost connection no longer fails an upload. The task shows "Waiting for connection" and continues from the bytes the host already has when the connection is back. Uploads interrupted by closing or reloading the page are offered again on the next visit: pick the same files and they continue where they stopped, or discard them. Hosts keep unfinished uploads for 24 hours instead of 1 (not across a host restart).
- **[all]** Compress: choose how hard to compress (None, Fast, Normal, Maximum) for ZIP and TAR.GZ; the choice is remembered in the browser. None is fastest and suits photos and videos. API: optional `level` on the `compress` task (`store`, `fast`, `normal`, `max`; default `normal`).
- **[frontend]** Photo preview: pinch with two fingers or turn the mouse wheel to zoom towards that point; drag to move a zoomed photo; double-tap or double-click to zoom in and back.
- **[frontend]** Video player on phones: the 10 s back/forward buttons and the volume slider are shown in portrait too (the time moves above the seek bar). Double-tap the left or right half to seek 10 s back or forward (more taps add 10 s each); slide up or down on the left half for brightness and on the right half for volume.
- **[frontend]** Duplicate Files, Empty Files & Folders and Large Files load the next results automatically while scrolling instead of a "Show more" button (a small button stays for keyboards).

### Fixed (1.1.0 line)
- **Size map stopped early:** large drives got "Measuring took too long and stopped early" after 2 minutes, with sizes too low. Both hosts now measure until the folder is complete (stopping only if the page is left); the desktop host measures the top-level folders in parallel, and the page shows how long it has been measuring.
- **Right-click with a selection:** right-clicking empty space between or around the selected files no longer clears the selection; it opens the menu for the selected items.
- **Trash wording:** the selection toolbar and the preview said "Delete" for moving to the Trash; every such button now reads "Move to Trash".
- **Size map:** choosing another folder cleared nothing until the new map was measured, so the previous folder's map stayed on screen. It is now cleared at once and "Measuring" is shown.
- **Edit from the preview:** pressing Edit on a text or code file in the preview opened the editor and then the preview again on top of it. The editor now stays open.
- **[frontend]** Folder picker: drive and volume roots can be chosen as the destination again; Recent destinations is now an entry in the folder list that opens all of them; a long destination name wraps on its own line instead of pushing the buttons apart.

### Changed
- **[all]** Version 1.1.0 for the desktop and Android hosts and the web themes (builds go to `dist/<os>/1.1.0/`).

### Added
- Move and copy ask about each name clash like uploads: a folder can be merged (clashing files inside are asked about too), renamed or skipped; a file replaced (old one to Trash), kept under a new name or skipped, each with "do the same for the rest". A file kept next to one of the same size is compared by SHA-256 on the host; an exact copy can be skipped, transferred anyway, or for a move left in place while the moved file goes to Trash. Applies to Move to…, Copy to…, paste and drag and drop.
- API: per-item choices (`items`) with folder merge on `/files/move`, `/files/copy` and the move/copy tasks, on the desktop and Android hosts.
- The browser tab is titled "Lanova - <device name>" after sign-in, so tabs of several hosts can be told apart.
- Uploads ask before overwriting or mixing: an existing folder can be merged, renamed or skipped; an existing file replaced (the old one goes to Trash), kept under a new name, or skipped, each with "do the same for the rest". A file kept next to one of the same size is hashed in the browser (SHA-256 in a worker, any size, plain HTTP included) and compared with the host's hash, so an exact copy can be skipped before it is sent.
- API: `replace` per file in `POST /uploads` and `GET /files/{id}/hash`, on the desktop and Android hosts.
- Task list: each task has a collapsible "Details" section with its source and destination (host paths for moves, copies, duplicates, compress, extract, Trash and delete, read before the task starts; uploaded files and the target folder; downloaded items; the folders a scan covers, with its minimum size or what an empty-items scan looks for).
- Floating task panel: shows only tasks still running or paused and is named after what runs ("1 large files scan running", "2 uploads in progress", "1 move in progress"); scans show an icon and badge for their kind.
- Duplicate Files: "Select by folder group" lists duplicates grouped by the set of folders their copies are in (largest first, with the space each can free); ticking a folder selects its copies in that folder group only. The "Always keep one copy" switch applies here too.
- Large Files page under Clean up (and "Find large files" in the folder and drive menus): lists files of at least a chosen size (MB or GB, 500 MB by default, the last size is remembered), largest first, for review and removal through the Trash. API: duplicate scan mode `large` with `minSize`, group kind `largeFile` (both hosts).
- Rename several files and folders at once (context menu, selection bar or F2): a name template with `{name}` and a numbered `{n}` (start and digits), or a prefix and suffix; files keep their extension, a live preview shows every new name and blocks clashes. Uses the existing rename endpoint, no API change.
- Empty Files & Folders page (sidebar, and a folder or drive's context menu): finds zero-byte files, folders with no files inside, or both, for review and cleanup through the Trash. API: duplicate scan mode `empty` with `empty: ["files" | "folders"]`, group kinds `emptyFile` / `emptyFolder` (both hosts).
- Shortcuts open what they point to: Windows `.lnk` and `.url`, freedesktop `.desktop` links and symbolic links. The host checks the target is inside the user's locations; web links open in a new tab after asking. API: `GET /files/{id}/link-target` (both hosts).
- Shut down the host after all pending tasks finish, from the task list: admins only, when enabled in the host app's Settings (off by default; desktop host). API: `ServerInfo.shutdown`, `GET`/`POST`/`DELETE /host/shutdown`, server event `hostShutdown`.
- Duplicates: show all groups or only those with a selected file; Select by folder has an "Always keep one copy" switch (on by default) so a file whose copies are all in the ticked folders is never fully selected.
- Previews for Word documents (.docx, via `docx-preview`), spreadsheets (.xlsx via `read-excel-file`, .csv/.tsv with sheet tabs and a 2,000-row cap) and TIFF images (`utif`, drawn losslessly), all rendered in the browser and loaded only when needed.
- The preview checks first whether this browser and device can show a file (type, media support, size limits that are lower on small or low-memory devices) and otherwise shows the "no preview" card with Download instead of an error, also when loading fails.
- When a file's content does not match its extension, the preview can show it as the detected type without renaming it.
- Clear list on Recent Files (hides the current entries in this browser) and Starred (removes all stars after confirmation).
- HEIC thumbnails: the desktop host makes them with ffmpeg (7.1+) when installed; where a host cannot, the browser decodes visible HEIC files itself. The HEIC preview now draws the decoded image directly instead of converting it to JPEG.
- HEIC/HEIF photos open in the preview in every browser: decoded in the browser with `heic-to` (WebAssembly, loaded only for HEIC files). Both hosts allow `'wasm-unsafe-eval'` in `script-src` for it.
- Root `build.ps1` / `build.sh` build several platforms in one run (Windows, Linux via WSL, Android), building the web interface, icons and desktop GUI frontend once and reusing them. The platform scripts gain `-SkipIcons` / `--skip-icons`, Android `-SkipWeb` / `--skip-web`, and the Linux desktop script `--arm64`.
- Name conflicts when pasting, copying, moving or extracting open a dialog with an editable suggested name (or Replace) instead of failing; copying into the same folder suggests "Name (2)". API: `rename` resolution with `names`, self-conflicts, extract `name` (both hosts).
- Duplicate and Get info for multiple selections; Get info totals with Calculate for folders, and copy buttons for name and path.
- Current folder More actions: Get info, Copy to, Move to, Copy folder name, Add to Starred and more.
- Show in the host's file manager for browsers running on the host (`POST /files/:id/reveal`, `client.canReveal`; desktop only).
- Trash shows where items are stored (`GET /trash/locations`) and supports multi-select (Ctrl+A, Shift, touch).
- Path info buttons in Duplicates and Trash show the full location on hover or tap; Duplicates can select all copies by folder.
- **[desktop]** Real thumbnails: `GET /files/:id/thumbnail?size=` returns a small JPEG (cached on disk under the cache folder, capped at 512 MB) instead of the original file, so folders of large photos load quickly. JPEG (EXIF rotation applied), PNG, GIF, WebP, BMP and TIFF are scaled by the host; on Windows, videos, PDFs, Office documents and audio cover art use the installed Shell thumbnail handlers, and with `ffmpeg` on `PATH` (Windows and Linux) videos and cover art get a frame. Files without a preview return 404.
- **[android]** Thumbnails for audio cover art and the first page of PDFs, and video frames on Android 9 and older. Large images the decoder cannot read are no longer sent whole as their own thumbnail (only images up to 256 KB).
- **[frontend]** Grids show thumbnails for videos (with a play mark), audio covers, PDFs and documents wherever the host has one, and ask for small sizes (64 px in lists, 320 px in grids). A file the host has no thumbnail for is asked once per page load.
- **[frontend]** **Audio player** with the video player's controls: play/pause, seek bar, ±10 s, previous/next file, volume, speed, repeat and *play the next file automatically*, with cover art when the host has it. Keys: Space/K, ←/→, J/L, ↑/↓, M, 0-9, < >, N/P.
- **[frontend]** The preview has a **More actions** menu with everything the file's ⋯ menu offers. Opened from Duplicate files it also has **Delete** (to Trash), and opened from Trash **Delete permanently**; after either, the next file is shown.
- **[frontend]** **Find duplicates** in the selection actions and context menu for any number of selected folders (one scan, up to 20 folders), not only a single folder.
- **[frontend]** **Recent Folders** in the sidebar: folders opened in this browser, newest first, with Clear list. Folders that no longer exist are dropped.
- **[frontend]** Move to / Copy to show **Recent destinations**, newest first; one click selects, a double-click opens.
- **[frontend]** Videos the browser cannot play (for example MPG, AVI, WMV) name the format and suggest downloading. Browsers have no decoder for MPEG-1/2, so such files are not converted.
- **[desktop]** `build.sh --webkit 4.0` builds the Linux GUI against WebKitGTK 4.0 as `lanova-focal`, for Ubuntu 20.04 and other distributions without WebKitGTK 4.1 (build it on Ubuntu 20.04).
- **[all]** **Chunked uploads** (`/api/uploads`, docs/API.md): files are sent in 8 MB chunks, so no request holds a whole file in memory and a lost connection resumes from what the host stored. The host checks names, the upload limit and free space for the whole batch before any byte is sent, and explains why an upload cannot start (for example how much space is needed and available). Hosts without chunked uploads still get a single form upload.
- **[frontend]** Files and folders selected together upload as one batch: one file at a time, each in its own requests (also on hosts without chunked uploads). The task shows the overall percentage and how many items are uploaded, and there is one Completed or Failed notification for the batch. A failed file no longer stops the rest; the result lists what failed. Cancelling removes partial data on the host, also while a file is being finalized. Real uploads no longer show the demo-mode "(simulated)" message.
- **[frontend]** Uploads show **Uploading** (bytes stored on the host), then **Finalizing** (files being moved into place), and **Done** only when every file is available on the host, with "n of m files on the host".
- **[all]** **Host paths** (`POST /files/paths`, `POST /files/resolve-path`, docs/API.md): **Copy path** copies each item's real path on the host in its own format (`C:\Users\…` on Windows, `/home/…` on Linux, `/storage/emulated/0/…` on Android), from the context menu, the selection actions and the More actions menu of the current folder and the Drop Zone. The path box opens with the current folder's host path and accepts host paths; folder names (`/Documents/Reports`) still work.
- **[frontend]** An item's ⋯ button shows actions for that item only, even inside a multi-selection, and leaves the selection as it is; right-click on a selected item still acts on the whole selection.
- **[frontend]** Previewing keeps the selection: double-click a selected file, use Space on the focused item, or Preview from its ⋯ menu.
- **[frontend]** The drop overlay says what the drop will do: **Move into**, **Copy into** (Ctrl or Alt held), **Upload to** (files from the computer), or **Drop into** on touch screens, which then ask Move here / Copy here.
- **[frontend]** Phones: the search box stays focused and full width while its This folder / All files switch is used.
- **[frontend]** **Copy to Drop Zone** next to **Move to Drop Zone** in the context menu and selection actions; both are now always listed and disabled while the Drop Zone is closed.
- **[frontend]** Touch drag and drop asks **Move here** or **Copy here** on release (a mouse drop still moves, or copies with Ctrl).
- **[frontend]** Phones: the path input and a focused search box take the whole row; the other controls in that row hide meanwhile.
- **[frontend]** **Go to a path**: the path button next to the breadcrumbs (or Ctrl+L) takes a typed path such as `/Documents/Reports` (case-insensitive, `\` or `/`). An existing folder opens; a file opens in its folder with a preview; otherwise the field explains that nothing exists there.
- **[all]** **Folder size on request**: Get info on a folder has *Calculate size*, which counts files, folders and total size on the host (`GET /api/folders/{id}/summary`). Nothing is calculated until asked.
- **[frontend]** **Touch drag selection**: on phones and tablets, a long-press on empty space in a file panel starts a selection rectangle; dragging selects every item it touches, like the mouse rubber band on the desktop.
- **[all]** **Compress to TAR and TAR.GZ** besides ZIP: the Compress dialog has a format choice, and the extension follows it. Both hosts write all three formats (`format` in the `compress` task).
- **[all]** **Archive contents without extracting**: the preview of a ZIP, TAR, TAR.GZ or GZ file has *Show contents*, a folder tree with sizes and dates read by the host (`GET /api/files/{id}/archive`, up to 5000 entries).
- **[frontend]** Uploads and downloads on real hosts show their actual progress in Pending and Recent Tasks and can be cancelled. Downloads over 1 GB go to the browser's own download manager.

### Changed
- Volumes: each drive has a "Clean up" menu (find duplicates, empty files and folders, large files) instead of only Find duplicates; long drive names and mount paths wrap on phones instead of making the page scroll sideways.
- Headless desktop host: when a network interface connects or disconnects, the console clears and prints the connection details again, with the added and removed addresses, instead of only noting that the network changed. Redirected output (a log file) gets the change appended.
- Reloading or closing the page while an upload or download is in progress now asks first: those transfers run in the page and stop on leaving. Host tasks and scans keep running and reappear after a reload.
- Navigation: Duplicate Files and Empty Files & Folders are grouped under a collapsible "Clean up" item (opens on a tool page, remembered per browser); the Meridian rail shows one Clean up entry.
- Duplicate Files on phones: select extra copies and select by folder fold away behind a "Selection & view options" button; the group filter (All groups / Selected groups) stays visible next to the List/Grid switch.
- Get info, Duplicates and Trash show locations as the real folder path on the host (C:\Users\me\Downloads), without the volume name; Trash keeps the old form when the original folder is gone.
- Duplicating files and folders runs as a background copy task, so it shows progress in the task list (one task per folder for multi-selections).
- Duplicates: the listing fits small screens; Select by folder scrolls its list into view below the sticky toolbar and shortens the start all folders share (the full path stays in the info button). Get info has a copy button for Location.
- The Recent page is titled "Recent Files".
- **[frontend]** "This folder changed on the host" is shown only for changes made elsewhere (other devices or software on the host). Changes from this browser's own uploads, tasks and file actions, including the host's delayed echo of them, refresh the folder silently.
- **[frontend]** The preview header on phones shows the file icon and full name on their own row, with the buttons below.
- **[frontend]** Shared web resources (icons, manifest, `theme-init.js`, env files and build settings) moved from `web/indigo/` to `web/shared/`; every theme's build hashes all asset file names through `build.rollupOptions`.
- **[frontend]** The Compress menu item no longer says "to ZIP", since the format is chosen in the dialog. Every task in Pending and Recent Tasks shows a readable type badge (Move, Copy, Extract, Compress, Upload, …) in all languages.
- **[all]** Release output in `dist/` is no longer tracked in Git; build scripts still write to `dist/<os>/<version>/` locally.
- **[frontend]** The task list, panel and sidebar show the newest tasks first.
- **[all]** Finished tasks stay listed until you choose Clear or the host stops, also after reloading the page. Hosts no longer drop finished tasks after 24 hours (at most 500 per user are kept), and Clear removes them from the host.

### Added
- **[all]** **Background tasks** (`/api/tasks`, docs/API.md): move, copy, Move to Trash, delete, Empty Trash, extract and compress run on the host with real progress (bytes or items) in Pending and Recent Tasks, and can be cancelled. Selections clear as soon as a task starts; the synchronous routes remain for older clients.
- **[all]** **Extract here** for ZIP, TAR, TAR.GZ/TGZ and GZ archives (zip-slip protected, links skipped, free space checked) and **Compress to ZIP…** for any selection.
- **[frontend]** The Move/Copy folder picker can create and rename folders.
- **[frontend]** Trash shows how many items it holds and the space they use.
- **[desktop][android]** While the built-in administrator still has its default password, the host app shows the first sign-in credentials; the login page says where to find them.

### Fixed
- Menus keep a clear gap above the bottom of the window, also when items appear after the menu opens.
- Trash on phones: with items selected, the Restore, Delete and Empty Trash buttons move below the title, so the item count and size stay readable.
- Sidebar: the menu and Recent tasks scroll together when they don't fit (Clean up open); the storage card stays at the bottom.
- Phones: the Browse files (Overview) and Duplicate files (Volumes) buttons sit below the page heading, aligned right.
- Duplicates results toolbar: on phones the selection count with Clear, then the selection tools, then Move to Trash with the view toggle on the right; on wider screens the view toggle sits at the far right. Select by folder no longer overflows the page; long folder paths wrap.
- QuickTime (.mov) videos play in the preview like MP4 where the browser supports their codecs (previously refused by the support check).
- Phones: the preview's Close button stays at the top right next to the file name; the separate Star button is hidden (it remains in More actions).
- Long context menus open above the pointer or scroll inside the window, so every entry is reachable.
- Recent Files, Recent Folders and Starred follow the Trash layout: actions beside the title, the filter across the row and the view toggle on the right.
- Phones: page header actions stay beside the title (Overview, list pages); All Files keeps Upload, New folder and More actions on the right of long folder names, shows the counts below the name and adds a button that shows the full name.
- Icon alignment in search fields, the search scope button and the breadcrumb; the Add folder or drive button in New scan matches the height of the chosen locations.
- **[frontend]** Task badges show the operation (Move, Copy, Trash, Delete, Empty Trash, Extract, Compress) instead of the raw key `layout.tasks.kind.task`, and network drives on the Volumes page show "Network" instead of a raw key.
- **[desktop][android]** A rejected upload chunk is read to the end before the error is sent, so the browser gets the error instead of waiting forever.
- **[android]** Uploading large files (several hundred MB) no longer crashes the host: the single-request upload buffered file parts in memory. It now refuses bodies over 64 MB with a clear message, and large files use chunked uploads that stream to disk.
- **[frontend]** The File info dialog and menus open above the photo, video and file preview.
- **[frontend]** Duplicate Files: the "Best quality" and "% similar" labels have readable contrast in every theme.
- **[android]** The Open in browser icon matches the desktop app.

### Changed
- **[android]** Server screen: the address actions (Copy, QR code, Share, Open in browser) are icon buttons with tooltips and 48 dp touch targets.
- **[frontend]** The task panel title names what runs: "1 duplicate scan running", "2 transfers in progress" or "3 tasks in progress" (and "… finished").
- **[frontend]** **Show in folder** opens the containing folder and selects, scrolls to and highlights the file. It is used by the context menu, Shared and Duplicate files, whose button now says what it does.
- **[frontend]** Menus never get wider than the screen, so the address list fits phones. On phones the Filter button shows only its icon (and the number of active filters).
- **[frontend]** Breadcrumbs show as many folders as fit (main panel and Drop Zone). When some don't fit, "…" opens the complete path, and every folder in it can be opened.
- **[frontend]** The header's address list has the same Copy and QR code buttons on every row.
- **[frontend]** Meridian hides the bottom navigation bar on phones while the Drop Zone is open.
- **[frontend]** "simulated" in the transfers panel is shown only in mock mode.
- **[frontend]** Menus: submenus such as Theme and Language open only on click (or Enter / →), no longer on hover.
- **[desktop]** **Start server on launch** is now on by default for new installations. Existing configurations keep their setting.
- **[frontend]** Sidebar: "Recent" is now **Recent Files**.
- **[frontend]** Settings → Server: the reported addresses are a full-width list that wraps on phones (it used to overflow), with copy and QR buttons per address.
- **[desktop][android]** The default and fallback web theme is now **Aurora** (then Indigo). The host setting is labelled "Default web interface theme". Hosts that already saved `ui.webTheme` keep their choice.
- **[all]** The web interface moved from `frontend/` to **`web/indigo/`**. `web/` holds one folder per theme, and `indigo` is the current design: an indigo accent on slate neutrals. Updated to match:
  - build scripts (desktop and Android)
  - the Android Gradle web bundle
  - the icon generator
  - the desktop window's shared styles
  - dev launchers and docs

  See `web/README.md`.

### Fixed
- **[android]** **Start on boot** could fail silently. The receiver opened the database before starting the service, and on a slow boot that ran past Android 12+'s short window for background starts, so Android refused and the error was only logged. The setting is now mirrored in a small file and the service starts immediately. The hint also mentions vendor "autostart" settings (Xiaomi, Oppo, Huawei).
- **[android]** Low contrast in light and dark mode. The theme used wallpaper-based dynamic colours (API 31+) or stock Material colours, which aren't Lanova's palette and don't guarantee contrast. It now uses explicit Lanova light and dark colour schemes based on the web tokens, checked for contrast. The window, splash and system bars follow the in-app Light/Dark/System choice.
- **[frontend]** Host detection: a browser on another device that opened the UI through the host's LAN IP was told it was "This Computer".
  - Detection now comes from the server: `ServerInfo.client { ip, isHost }`, computed from the TCP peer address against every address on every network interface (IPv4 and IPv6).
  - The labels are now **"This Device"** and **"Host Device"**.
- **[desktop]** Switch Database wizard: fields and buttons overflowed the card at smaller window sizes. Its columns now follow the card's own width (container queries) instead of the window's, inputs fill and shrink with their cell, and the button rows wrap.

### Added
- **[frontend]** **Video player** with Lanova's own controls instead of the browser's.
  - Play/pause, a seek bar showing the buffered range and the time under the pointer, ±10 s, volume and mute (remembered), speed 0.25 to 2×, repeat, picture-in-picture where supported, and full screen.
  - Keyboard: Space/K, ←/→ (5 s), J/L (10 s), ↑/↓ (volume), M, F, 0-9, and < > for speed. Controls hide while playing.
- **[frontend]** **Previous / Next** buttons and an "n / total" counter in the preview header, plus swipe on touch screens.
  - A preview reopened from the address (reload, Forward) gets its folder's files to step through.
- **[frontend]** **Drag selection:** press on empty space in a file panel and drag a box to select the files it touches. Ctrl/⌘/Shift adds to the selection, and the panel scrolls near its edges. Mouse only; touch is unchanged.
- **[frontend]** Duplicate files: a **More actions** menu on every file (the full file menu: open, download, rename, info, trash…) and **Preview group**, which steps through the files of one group.
- **[all]** **Folder preview in Trash:** look inside a deleted folder and its subfolders, and preview the files in them, read-only.
  - API: `GET /trash/:id/children` and ids `t<n>.<base64url(path)>` for items inside a trashed folder (docs/API.md), on both hosts.
  - Links are never followed, and malformed or escaping paths are refused.
- **[frontend]** New **error page**: what happened, a reassurance that the files are unaffected, Reload / Go to Overview / Go back, and folded technical details with a copy button. It replaces the router's developer screen.
- **[frontend]** **Duplicate Files** in the sidebar. The page has a **New scan** panel: add up to 20 folders or drives (or none = all locations), choose exact or visual, start.
  - Results have a grid and a list view (remembered), and a checkbox per group that selects or clears every file of the group.
  - `POST /duplicates/scans` takes `folderIds` on both hosts. A folder inside another chosen one is scanned once.
- **[frontend]** Opening a preview puts `?preview=<id>` in the address: the browser's Back button closes it, Forward and reload open it again, and arrow keys replace the entry instead of adding one.
- **[all]** Preview in **Trash**: an eye button and double-click, read-only (no star, share, edit or download). Hosts serve trashed files at `GET /files/{trashId}/content` (owner only, inside the user's locations).
- **[android]** Starting the server without access to any storage shows a dialog. It offers all files access, a folder on internal storage, each connected SD card or USB drive, or "Start anyway". Starts at boot post a notification instead.
- **[all]** **Duplicate files**: find duplicates in a folder, a drive or all locations, including subfolders.
  - **Exact duplicates** compare the content (SHA-256). **Visually similar images** match pictures across formats, sizes, compression and small edits. Each group says which kind it is, and byte-identical members are marked.
  - Available in the folder and drive context menu, the empty-space menu, More actions, the selection bar, the Drop Zone menu, Volumes and the new Duplicate files page.
  - Scans run on the host in the background (at most 2 at once) and appear in the task list with pause, resume and cancel. They only read. Results are reviewed first, files go to Trash, and selecting every copy of a file asks again.
  - API: `/duplicates/scans` on both hosts (docs/API.md). Desktop adds the Go package `golang.org/x/image` for WebP, BMP and TIFF, and skips OneDrive files that are only in the cloud.
- **[frontend]** **Neon Light** web theme (`web/neon/`), light first with a night variant. Its build fails when a colour pair drops below WCAG AA.
- **[frontend]** The actions area between the breadcrumb and the files can be hidden with the button at the end of the breadcrumb row. The choice is remembered; Ctrl+F or / shows the area again, and a dot marks a hidden search or filter.
- **[frontend]** Code, text and Markdown preview with CodeMirror 6: syntax highlighting for JS/TS, Python, HTML, CSS, JSON, Markdown, SQL, XML, YAML, Go, Java/Kotlin, C/C++/C#, PHP and Rust, plus line numbers, search and line wrapping. Markdown is rendered with marked and sanitized with DOMPurify, with a Source tab. Everything loads lazily and is bundled for offline use.
- **[frontend]** **Edit** for text, code, Markdown and config files: from the context menu or the preview's Edit button.
  - The editor saves straight to the host, with Ctrl+S, undo/redo, search & replace, auto-indent, bracket matching, folding, line wrap and a live Markdown preview.
  - It asks before discarding unsaved changes. If the file changed on the host meanwhile, it offers to overwrite or reload.
- **[frontend]** File-type check: when a file's content doesn't match its extension, the preview offers to rename it to the right extension, with **Not now** and **Don't show again for this file**. **Settings → General → Check file types** turns it off (on by default).
- **[all]** `GET /files/{id}/type` (type detected from content) and `PUT /files/{id}/content` (save edited text; 409 `modified`, 413 `too_large`) on both hosts, plus activity type `edit`.
- **[all]** Live storage and folder updates. The event stream sends `storage` (a volume was connected or ejected, or access was granted or revoked) and `files` (folders whose contents changed, also outside Lanova). The web interface refreshes the volumes, the tree and open folders, and shows a notification. Hosts watch only folders that clients have open, by polling, so the cost doesn't depend on disk size. See docs/API.md.
- **[android]** Live `storage` and `files` events, with polling only of folders that clients listed recently. SAF drives that aren't connected are hidden from storage and the folder tree.
- **[android]** When an SD card or USB drive without access is connected, the app asks for access (a notification, or a dialog while the app is open). Granting it updates connected browsers.
- **[android]** "Open in browser" next to each server address. The language picker shows "हिन्दी (Hindi)"; English stays "English".
- **[android]** **Start server on launch** setting, on by default.
- **[frontend][desktop]** A QR code next to the copy button for every server address: web Settings → Server, the top bar address menu and copy button, and the desktop Server page. It uses the bundled `qrcode-generator` (MIT), so it works offline. The Android host already had one.
- **[desktop]** **Start server on boot**: Lanova opens minimised when you sign in. It uses the Windows `Run` key or a Linux XDG autostart entry. Off by default.
- **[frontend]** **Meridian** web theme (`web/meridian/`): Material-inspired.
  - Deep teal and amber tonal palette, light and dark.
  - Layout: a navigation drawer that collapses to a rail (Ctrl+B) on desktop, a rail on tablets, a bottom navigation bar with "More" on phones, and a 64 px top app bar with a server chip.
  - Components: pill buttons and switches, a 12/16/28 px shape scale, elevated menus and dialogs, a rounded content pane.
  - It reuses Indigo's application code and replaces only presentation components (layout, UI primitives) through `src/overrides/`, so every feature is kept.
- **[frontend]** Per-browser interface theme: **Settings → General → Interface theme** (or "Host default"). It is stored in the `lanova_theme` cookie and applied on reload. "Reload now" is disabled while transfers run.
- **[desktop][android]** `ServerInfo.webThemes { available, default }`. Both hosts serve the theme named in a browser's `lanova_theme` cookie when it is packaged, and send page responses with `Vary: Cookie`.
- **[frontend]** **Aurora** web theme (`web/aurora/`): glassmorphism with frosted translucent surfaces over an indigo / violet / blue gradient backdrop, gradient accents and smooth transitions, light and dark.
  - Presentation only: it runs Indigo's application code unchanged with its own styles, so every feature is identical.
  - Indigo is unchanged and stays the default.
- **[desktop][android]** Host-selected web theme (`ui.webTheme`, default `indigo`).
  - Where to choose it: desktop **Settings → Web interface**, or `lanova config set ui.webTheme aurora`; Android **Settings → Appearance → Web interface theme**.
  - The choice persists and is included in Android backups.
  - It applies on the next page load, with no restart. Open pages and transfers are never interrupted: missing files are served from the other packaged themes.
  - Unknown themes fall back to Indigo.
  - Both hosts' builds package every `web/<theme>/dist` (desktop: `internal/webui/static/<theme>/`; Android: assets `webui/<theme>/`).
- **[desktop][android]** `ServerInfo.client` in `GET /api/server` on both hosts.
- **[android]** `ThemeContrastTest`: fails the build if key colour pairs fall below WCAG AA (4.5:1 for text, 3:1 for outlines).

### Removed
- **[android]** The Update section in Settings, together with `UpdateChecker` and the `updates` config. Saved configs that still contain `updates` keep loading. Other platforms are unchanged.

### Changed
- **[all]** The default port is now **7468**, which avoids conflicts with software that commonly uses 8080, 8000, 3000, 5000, 5173 or 8443. It stays configurable. Saved configurations that still have the old automatic default 8080 move to 7468 once (`configVersion` 1); a port chosen on purpose is kept.
- **[desktop]** `lanova users add` grants all permissions by default. `--role` replaces this, and `--all-permissions=false` turns it off.

### Fixed
- **[android]** Release APKs failed to install with "App not installed as package appears to be invalid": without `keystore.properties` the build produced unsigned APKs, which Android refuses. Release builds now fall back to this machine's debug key and are named `…-release-localsigned.apk` (installable for testing, not for publishing); with `keystore.properties` they are signed with the release key as before. The build script also no longer copies debug APKs into release output.
- **[all]** The app icon is now consistent everywhere. The exe, window, taskbar and (future) installer showed the Wails default logo, because Wails generated its own icon when the project had none.
  - `branding/icon.svg` is now the single source.
  - `branding/generate.mjs` produces every format from it: web favicon/PNG/touch icons and manifest, the desktop window logo, the Wails app icon, the Windows multi-size `.ico`, and the Linux hicolor PNGs.
  - The build scripts run the generator.
- **[frontend]** Settings scroll-spy: the section in view now becomes active while scrolling, without clicking. Previously the first section stayed active.

### Added
- **[android]** Stage 8 release and testing:
  - The build script produces both flavors' release APK and AAB in `dist/android/1.0.0/`. Signing is verified with `apksigner`, and the README documents the release key, the release process and Google Play.
  - Both release APKs install, and the `full` release passes the device smoke test, on Android 8.0 (API 26), 11 (API 30), 13 (API 33) and 15 (API 35) emulators. The test matrix and what is still untested are in `android/README.md`.
- **[android]** Stage 7 settings, logs, backup and background behaviour:
  - Settings are stored in Room (schema version 5, migrated on a real device from v4) in the desktop's section shape (`server`, `tasks`, `transfers`, `logging`, `trash`, `ui`, `updates`). They are validated as a whole and applied live; the old SharedPreferences port is carried over once.
  - Native Settings tab:
    - Interfaces to serve (all or selected; requests arriving on other interfaces get `403 interface`, and loopback always works).
    - Start on boot and open-in-browser after start (both off by default), maximum upload size, background task concurrency, and the trash method (app-managed).
    - Theme (System/Light/Dark) and the native UI language, with per-app languages taken from the i18n folders (`locales_config.xml` is generated).
    - Battery-optimisation status with a guided link, rotating log level and retention, a log viewer (app log plus activity history), and log export.
  - Rotating private app log (`logs/lanova.log` with numbered backups) recording app start, server start/stop/errors, backups and request failures, with secrets masked. Unhandled request errors return a JSON `500 internal`.
  - Backup and restore of app data (users with password hashes, roles, permissions, scopes, permission names, stars, activity, settings) to a file the user picks. Restore validates the whole file first, replaces the data in one transaction and signs everyone out. Storage grants are device-specific and not included.
  - Start on boot via `BOOT_COMPLETED`, verified with a real reboot. A refused background start is logged instead of crashing.
  - A daily WorkManager maintenance job prunes logs, ended sessions and old activity.
  - Update infrastructure in the same config shape (`updates: { enabled, url, channel, forced }`), disabled by default with no network calls while off. The `play` flavor defers to Google Play. The desktop host does not have this section yet and should adopt the same shape.
- **[android]** Stage 6 trash, activity, undo and devices, with the desktop host's API and rules:
  - Trash:
    - App-managed trash (ADR-16) in `.lanova-trash` at the root of each volume, using a native move so nothing is copied. Original locations are kept in Room for restore.
    - Restoring recreates missing folders and gives a clashing name a unique one. Root sees every user's trash.
    - `DELETE /trash` empties it, and items can be deleted from the trash. A replaced item on move/copy goes to the trash.
    - Read-only volumes, and SAF providers that cannot move natively, answer `trash_unavailable` instead of pretending a delete is reversible.
  - Activity:
    - History of file operations, sign-ins (including failed ones), sign-outs and device changes. Keys that could hold secrets are never stored.
    - `GET /activity/mine` returns undo states, `GET /activity` the overview (`activity.viewAll` sees everyone's), and `GET /files/recent` is built from the history.
  - Undo of your own actions: rename and move back (also across volumes), copy, upload and an empty new folder to the trash, and a trashed item restored. Anything changed since is refused with a reason (`already_undone`, `changed`, `missing`, `forbidden`, `irreversible`, `not_owner`).
  - Devices (ADR-13): browser sessions with browser/OS/kind, online/idle/offline/blocked status, disconnect (your own, or anyone's with `devices.manage`), and block/unblock of an address. Blocking revokes that address's sessions and refuses its sign-ins; you cannot block your own address. `PATCH /devices/:id` answers `501` like the desktop host.
  - Shares: `GET /shares` returns `[]` and changes return `501 not_implemented`, as on the desktop host.
  - Room schema version 4 adds `trash`, `activity` and `blocked_ips`, with a tested migration chain 1→4.
  - The MediaStore trash (`IS_TRASHED`) is not used yet: the app-managed trash covers every volume that supports native moves.
- **[android]** Stage 5 files API on every volume type (File and SAF), with the desktop host's routes, shapes, codes and rules:
  - Browsing and reading:
    - Folder children (hidden items with `?hidden=true`), ancestor path and folder tree.
    - Item details, inline content with HTTP Range (206/416), and image/video thumbnails (JPEG, falling back to the original image).
    - Single-file download, or a streamed UTF-8 zip of several items or folders.
  - Changes: create folder, rename, move and copy (validated first, `409` with conflicts, `keepBoth` gives "name (2)", a copy into its own folder gets a new name, cross-volume moves copy then delete), duplicate, star (stars follow renames and moves), permanent delete.
  - Uploads stream multipart parts into place through a temporary file, so no partial file is ever visible. Folder uploads create their sub-folders, and an existing file keeps its name while the upload gets a unique one.
  - Search (name, kinds, date) stops after 8 s or the limit. `/files/starred` works; `/files/recent` and `/files/shared` return `[]` until activity (stage 6) and shares.
  - Security:
    - Other apps' data (`Android/data`, `Android/obb`) is never listed or served.
    - Names follow the desktop's rules, which FAT32/exFAT cards need anyway.
    - Volume roots and scope roots are `protected: "item"`, and read-only volumes are `"tree"`.
    - Symbolic links are deleted, never followed.
    - HTML, SVG and XML are served with a sandbox CSP; file responses carry exactly one CSP.
  - Until the trash (stage 6), deleting without `permanent` returns `400 trash_unavailable`, and `replace` conflicts need the permanent-delete permission.
  - Room schema version 3 adds `stars`, with a tested migration chain 1→2→3.
- **[android]** Stage 4 storage access:
  - Every accessible location is a volume behind one `StorageProvider` interface, with File and Storage Access Framework (SAF) implementations, so the API and future task engine never depend on the access method.
  - Volumes:
    - `internal`: shared storage, `full` flavor with All files access. Android 8–10 use the legacy storage permissions.
    - `sd-<uuid>`: SD cards and USB drives. They use direct access with All files access, otherwise a SAF grant.
    - `saf-<id>`: folders picked in the system picker, persisted with their grants. App-private storage is never a volume.
  - Ejected or unmounted cards and revoked grants stay listed as "Not available" with `rootFolderId: null`. The list updates on mount, unmount and resume.
  - Android 11+ does not allow a SAF grant for a whole SD card or USB drive, so the `play` flavor asks for a folder on it and explains why.
  - `GET /api/storage` returns `StorageInfo` with only the volumes the user may open, starting at their scope folder. Read-only grants are reported as `read-only`, and space shared by several volumes is counted once.
  - Item ids are `p` + base64url(`volumeId:path`) (ADR-11) and are decoded only into canonical relative paths: `..`, NUL, backslashes and non-canonical forms are rejected. File paths are resolved with `toRealPath`, so symbolic links cannot escape a volume. SAF paths are walked by name from the granted tree, never through a client-supplied URI.
  - Users can be limited to all volumes, selected volumes, or folders chosen in the system picker. A chosen folder is mapped onto a known volume, or refused if it lies outside every volume.
  - The native app has a guided Storage tab: All files access with a link to Settings, picked folders (add or remove), and SD/USB access. It re-checks on resume.
  - Room schema version 2 adds the `volumes` table with a tested migration from version 1.
- **[android]** Stage 3 authentication and users, with the same rules and API as the desktop host:
  - `POST /api/auth/login`, `logout`, `GET`/`PATCH /api/auth/me` and `POST /api/auth/password`. Every other `/api` route except `/health` now requires a session, including `/server` (which now fills `currentUser`) and `/events`.
  - Sessions use the HttpOnly, SameSite=Strict `lanova_session` cookie with the `X-Lanova-CSRF` header, or a Bearer token for clients that send `X-Lanova-Client: cli`. Tokens are random, stored hashed, and expire after 7 days without use.
  - Passwords are hashed with Argon2id in the desktop's encoded format. Five failed sign-ins in 15 minutes lock that username and address for 5 minutes. Changing your own password signs out your other sessions; an administrator disabling a user or resetting their password signs out all of that user's sessions.
  - Room database (schema version 1, exported to `android/app/schemas/`) with users, the built-in roles (Administrator, Editor, Viewer), the same permission ids, per-user scopes, sessions, login attempts and custom permission names. The default administrator is `root`/`root`.
  - The native app has Server, Users and Roles tabs. It warns while `root` still has the default password and links straight to changing it. Users can be created, edited, enabled or disabled, given a password, all permissions, roles and the "all volumes" scope, and deleted (root is protected). Roles can be created, edited and deleted (built-in roles cannot be deleted, and Administrator always keeps every permission). Permission names can be customised.
  - Choosing individual volumes and folders as scopes comes with storage access in stage 4.
- **[android]** Stage 2 server core:
  - An embedded Ktor (CIO) server runs in a foreground service (type `specialUse`). It serves the bundled web UI and `GET /api/health`, `/api/server` and `/api/events` (SSE `hello`, `heartbeat`, `shutdown`) on port 7468, the same as the desktop host.
  - Unknown `/api` routes return a JSON `404`.
  - Like the desktop host, it rejects sources outside loopback, private and link-local ranges (`403`) and host names that are not an IP literal or localhost (`421`), and sends the same security headers.
  - It holds a Wi-Fi lock while running. Its notification shows the address and has a Stop action.
  - A native host screen shows the server status, a validated port field, Start, Stop and Restart, and every address labelled *this device only* or *network* by interface (Wi-Fi, hotspot, USB, Ethernet). Each address has Copy, a QR code and Share, and the list follows network changes. A port that is already in use shows an error.
  - `/api/server` needs no sign-in until authentication lands in stage 3.
- **[all]** `.gitattributes` keeps LF line endings for `*.sh` and `gradlew`, and marks binaries.
- **[android]** Stage 1 scaffold of the Android host (`android/`): Gradle Kotlin DSL project (minSdk 26, targetSdk 35) with `play` (Storage Access Framework) and `full` (`MANAGE_EXTERNAL_STORAGE`) flavors, optional release signing via `keystore.properties`, native strings generated from the new `i18n/locales/<code>/android.json` namespace, launcher icons from `branding/icon.svg`, and `android/scripts/build.{ps1,sh}` that builds `frontend/dist`, bundles it into the APK and copies APK/AAB output to `dist/android/<version>/`. Plan: `docs/plans/android-implementation-plan.md`.
- **[desktop]** Multi-database support: PostgreSQL, MySQL, MariaDB and Microsoft SQL Server, besides SQLite.
  - **Dialect layer:** SQLite stays the default and is unchanged.
    - All SQL goes through a dialect layer in `internal/db`.
    - Each engine has its own goose migration set.
    - All drivers are pure Go, so `CGO_ENABLED=0` builds still work.
  - **Configuration:** `database` in `lanova.json` takes `driver`, plus `host`, `port`, `database`, `user`, `password` and `params`, or a raw `dsn`. The password is redacted everywhere.
  - **Case-insensitive usernames:** on every engine.
  - **`lanova db migrate-to`** copies all data to another database and switches to it. It tests the connection, migrates the schema and requires an empty target (or `--force`). It copies in one transaction, resets identities, verifies per-table counts and leaves the source untouched. It works in both directions, including back to SQLite.
  - **Portable backups:** `lanova db backup --portable` writes a `*.lanova.jsonl.gz` file, the only format for server databases. It restores into any engine, verified, in one transaction. `lanova db restore` accepts portable and SQLite backups for every driver.
  - **`lanova db drivers`** lists the supported databases.
  - **Desktop bridge:** `DatabaseInfo`, `TestDatabase`, `MigrateDatabase` (progress event `db:migrate`), `BackupDatabase` and `RestoreDatabase`. Errors use `db.*` keys.
  - **MongoDB:** evaluated and not supported; see `docs/decisions/database-support.md`.
- **[docs]** `docs/decisions/database-support.md`: the database architecture, how to add an engine, the MongoDB evaluation and how to run the integration tests.
- **[desktop]** Users, Roles, Permission names and Database pages in the desktop window.
  - **Users:** create, edit, enable or disable, and delete users. Root is protected, and a banner warns while root still has the default password.
  - **"Grant all permissions"** is on by default for new users.
  - **Accessible locations:** all drives, any set of drives, volumes or mount points, individual folders through a native picker, or any combination.
  - **Roles:** create and edit roles with grouped permissions.
  - **Permission names:** editable display names for permissions.
  - **Database:** backup, restore, and a guided database switch.
- **[desktop]** `PATCH /api/auth/me` and `POST /api/auth/password`. A password change signs out the user's other sessions.
- **[frontend]** Profile page (`#/profile`): edit the display name, view roles and permissions, and change the password.
- **[frontend]** Computer labels follow how you connect:
  - On the host, the localhost address is "This Computer".
  - From another device it is "Host Computer (only on the host)".
  - The address you are using is marked as the current connection.
- **[desktop]** Protected locations, enforced for every user (root included) and every API request (`403 protected`). Items carry `protected: "item" | "tree"`.
  - Drive, volume and mount roots, and users' top-level folders, can't be renamed, moved or deleted.
  - Windows and Linux system folders (separate lists) are read-only, contents included.
  - Container folders (`Users`, profiles, `/home`, `/media`…) can't be moved or deleted, but their contents can be changed.
  - Lanova's own data folders are protected too.
- **[desktop]** `GET /api/events`: a Server-Sent Events stream for live server status. It ends immediately with a `shutdown` event when the server stops.
- **[desktop]** `GET /api/activity/mine` and `POST /api/activity/{id}/undo`:
  - undo for rename, move, copy, upload, new folder and trash;
  - each entry carries an undo state with a reason, and undo re-checks permissions, folder restrictions and protection.
- **[desktop]** Application name setting in the desktop window (`ui.appName`), sent to browsers in `ServerInfo.appName`.
- **[frontend]** PDF previews use bundled PDF.js (offline, lazy-loaded), so they work on every device and browser over the LAN, not only where the browser has a built-in PDF viewer.
- **[frontend]** Recent Activity page with an Undo button per entry, disabled with an explanation when an action cannot be undone.
- **[frontend]** Web interface updates:
  - The main file browser keeps its folder in the URL (`#/files?folder=<id>`). Back, Forward, Refresh and pasted links restore the folder, and the back / forward buttons follow the browser history. Unknown or forbidden folders show an error with "Go to Home".
  - Enter submits every dialog with a primary action (new folder, rename, confirm, share, move/copy picker), but not during IME composition or while the action is disabled.
  - Live online status from `GET /events`: the top bar and Settings show Offline within seconds when the server stops, and Online again when it is back.
  - Protected system locations (`protected: "item" | "tree"`) disable rename, move, cut, trash and delete, and for `tree` also upload, new folder, paste and drop, with a "Protected system location" tooltip. The server's `403 protected` error is translated.
  - "Recent activity" page (`#/activity`) in the sidebar.
  - Settings: the section navigation highlights the section in view while scrolling.

### Changed
- **[frontend]** The localhost address is labelled "Host Computer".
- **[frontend]** Touch: long-press selects items (and extends the selection) instead of opening the browser's native menu or callout; the ⋯ button opens the actions.
- **[frontend]** The application name is no longer a web setting. The UI shows the name set in the desktop app (`ServerInfo.appName`), or "Lanova".

### Fixed
- **[desktop]** **Root cause of the GUI closing immediately:** cobra's Windows "mousetrap" treats any program started from Explorer as a mistakenly double-clicked CLI tool. It prints a hint to a console the GUI doesn't have, waits 5 s, and exits with code 1. Every double-click therefore ended before Lanova started, while launches from a terminal worked. Mousetrap is now disabled. The fix was verified by launching the compiled GUI through Explorer.
- **[desktop]** `wails build` no longer runs the app to generate bindings (`-skipbindings`). Those build-time runs opened the real database and wrote misleading "application started" log lines.
- **[desktop]** `lanova server start` and `restart` keep the `--port` and `--bind` the instance was started with.
- **[desktop]** The `.mjs` MIME type is registered (needed for the PDF.js worker on Windows). The CSP allows `blob:` fonts. The COOP header is dropped, because browsers ignore it on plain-HTTP LAN addresses and log an error.
- **[desktop]** The GUI could terminate silently: a GUI-subsystem program has no console, so startup errors and panics were invisible.
  - Fatal errors now show a native dialog and are written to `<logs>/crash.log`, including Go runtime crashes.
  - A window that fails to open (WebView2 or WebKitGTK missing) is explained in a dialog.
  - Every lifecycle step is logged.
  - When a second launch hands over to an already open window, that is also recorded.
  - Double-clicking `lanova-headless.exe` now starts the server, instead of flashing a help text that closes at once.
- **[frontend][desktop]** The web UI served by the host showed mock data: production builds used the mock services, and the backend file API did not exist yet. Production builds now always use the real API, with no mock code or data bundled.
- **[desktop]** Security: a Windows junction inside an allowed folder could point outside it, because Go's `EvalSymlinks` no longer follows junctions. Paths are now resolved with `GetFinalPathNameByHandle`. A regression test covers it.

### Added
- **[desktop]** Real backend (plan stages 4, 5 and 8, core parts):
  - **Authentication:** Argon2id passwords, and the default administrator `root` / `root` with every permission and all drives. Sessions use an HttpOnly, SameSite=Strict cookie with a 7-day sliding expiry and can be revoked. Mutations need a CSRF header, and repeated failed logins lock for 5 minutes.
  - **Roles and folders:** built-in Administrator, Editor and Viewer roles with stable permission ids. Each user has a list of accessible folders or drives, enforced on every request after resolving symlinks and junctions.
  - **Filesystem API:** drives and volumes (Windows drive letters, Linux mounts), listing, metadata, search, ranged content for previews and seeking, and streamed zip downloads.
  - **File changes:** streamed uploads (folder uploads keep their sub-paths), create, rename, copy and move with conflict handling (replaced items go to the trash), duplicate, star, an app-managed trash with restore, and permanent delete.
  - **Other pages:** Devices (signed-in sessions: disconnect, block), activity history, and storage.
- **[desktop]** `lanova users list | add | passwd | roles | scope add | scope clear | enable | disable | delete` for administrators. The desktop GUI screens for this come in stage 11.
- **[frontend]**
  - Real sign-in and sign-out, route guard, and the CSRF header.
  - Permission-aware actions and a lazy folder picker.
  - A read-only server section in Settings.
  - The API base URL comes from the page origin.
  - `npm run dev:mock` for mock-only UI development.

- **[all]** Multilingual UI: English (default) and Hindi in the web interface and the desktop window.
  - Shared `i18n/` folder: one folder per language (`locales/<code>/` with `meta.json` and one JSON file per area), a framework-free runtime with placeholders, plurals and English fallback, and `i18n/scripts/check.mjs`, which every UI build runs.
  - The language can be changed without a restart and is remembered.
  - Hindi text uses the bundled Noto Sans Devanagari font, so it works offline.
  - Dates, numbers and sizes are formatted for the chosen language.
- **[all]** Theme preference: System (default, follows the OS live), Light or Dark, applied instantly and remembered.
  - Web interface: per browser.
  - Desktop window: in `lanova.json` (`ui.theme`), and the native Windows title bar follows it.
- **[desktop]** Desktop window Settings page (language and theme). Errors from the Go side are translatable (`internal/uierr`).
- **[desktop]** Stages 1–3 of the desktop host (Go + Wails v2):
  - one `lanova` binary that runs the GUI, the CLI (`serve`, `server`, `config`, `db`, `logs`, `activity`, `version`) and a headless build
  - OS-specific config, data, log and cache locations with a validated, atomically written `lanova.json`
  - rotating JSON logs with secret redaction
  - SQLite (pure Go) with goose migrations, online backup and verified restore; activity history
  - an embedded web server serving `frontend/dist` and `/api/health` and `/api/server`, with start, stop and restart, Vite-style IPv4 address listing that updates on network changes, interface binding, auto-open browser (on by default), a LAN-only client guard, DNS-rebinding Host check and security headers
  - a single running instance, controlled from the CLI over a token-protected loopback endpoint
  - a desktop window with Server, Activity and About pages, reusing the web UI's design tokens
  - `desktop/scripts/build.ps1` and `build.sh`, which produce `dist/<os>/<version>/`
- **[docs]** Project-wide rules and decision log, `docs/ARCHITECTURE.md`, `docs/API.md` (canonical REST contract), platform rules for `frontend/`, `desktop/`, `android/`, `dist/README.md`, root `README.md`, and this changelog.
- **[docs]** `docs/plans/desktop-implementation-plan.md`: staged desktop host plan (approved), with decisions ADR-11…ADR-17.
- **[frontend]** Task list panel, touch drag-and-drop and mobile UI improvements.
- **[frontend]** Login page.
- **[frontend]** Initial web interface running on mock data: file manager, Drop Zone, drag and drop, previews, devices, shares, trash, settings.

### Changed
- **[frontend]** Default theme changed from Dark to System; the language setting now stores a language code (`en`, `hi`); older values such as `en-US` are migrated automatically.
- **[docs]** Recorded approved decisions ADR-6…ADR-10: Go + Wails v2 desktop host, browser-only clients, Android as host only, WebKitGTK + headless build on Linux, independent host codebases.
- **[docs]** The API contract table moved from `frontend/README.md` to `docs/API.md`; the README links to it.
