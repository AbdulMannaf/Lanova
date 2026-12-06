# Lanova — Frontend

A LAN file manager UI. A host (Windows, Linux or Android) runs the Lanova server; any device on the same network opens it in a browser, for example `http://192.168.1.5:7468`.

This package is the web interface. It talks to the Lanova REST API (`docs/API.md`). For UI work without a backend, `npm run dev:mock` runs an in-browser mock backend.

## Stack

React 18 · TypeScript · Vite 6 · Tailwind CSS 4 · Zustand · React Router (hash routing) · Lucide icons.
Drag and drop uses the native HTML5 Drag and Drop API, so there is no DnD library dependency.

## Getting started

```bash
npm install
npm run dev        # http://localhost:5173, proxies /api to the backend on http://localhost:7468
npm run dev:mock   # same, with the in-browser mock backend (`web/shared/.env.mock`); no backend needed
```

### Production build

```bash
npm run build      # type-checks, then writes static files to dist/
npm run preview    # serve dist/ locally
```

`dist/` is fully static. It uses relative asset paths and hash routing (`/#/files`), so a Go or Ktor server only has to serve `index.html` and `assets/`. It needs no rewrite rules.

### Environment

| Variable | Default | Meaning |
|---|---|---|
| `VITE_USE_MOCK_API` | unset | Dev only: `true` loads the mock services (set by `.env.mock`). Production builds always use the REST API, and the mock code and JSON are not bundled. |
| `VITE_API_BASE_URL` | `${window.location.origin}/api` | Optional override of the REST base URL. |

Sign-in uses the session cookie set by `POST /api/auth/login`; the dev proxy keeps the API on the page origin so cookies work. Mock mode accepts any non-empty credentials.

## Features

- **File manager**: grid and list views, breadcrumbs, back/forward/up, sorting, type and date filters, search in the current folder or across all files, and incremental rendering for large folders (`Pictures/Camera` has 420 items).
- **Operations** (mock): new folder, rename, move to Trash, permanent delete, copy, cut, paste, move to…, copy to…, duplicate, star, share, simulated upload/download with progress, and folder upload. Uploads read only metadata through the File API. An uploaded image, PDF, video, audio or text file can be previewed locally, and its bytes never leave the browser.
- **Selection**: click, Ctrl/⌘-click, Shift-click ranges, checkboxes, Ctrl+A, and arrow keys. On touch screens, tap opens an item, long-press enters or extends selection mode (the native long-press menu and callout are suppressed), and the ⋯ button on each item opens its actions.
- **Drop Zone**: a second, independent browser. It sits as a resizable right-hand panel on desktop and as a bottom sheet (collapsed/default/expanded) on mobile and tablet. Open it from the header toggle (Ctrl+\\) or from **Open in Drop Zone** in a folder's context menu. Its folder and size are remembered.
- **Drag and drop**: works in both directions between the panels, onto empty space or onto a specific folder (breadcrumb segments also accept drops). Multi-item drags show a count badge. Invalid targets show a forbidden cursor and a red outline. The whole move is validated before anything changes: it rejects a folder dropped into itself or its subfolders, read-only locations, and no-op moves. Name conflicts open a Replace / Keep both / Cancel dialog. Hold Ctrl/Alt while dropping to copy. Files dragged in from the OS are uploaded (simulated).
- **Preview**: image viewer with zoom/rotate and previous/next, paged PDF/document mock, spreadsheet grid, markdown/text, syntax-highlighted code, synthesized audio, and a generated sample video clip. Unsupported types show file info and a download placeholder.
- **Pages**: Overview, Volumes (platform-specific storage, including a read-only system volume), Recent, Starred, Shared (copy simulated link, change permission, disable, remove), Connected devices (details drawer, disconnect, block/unblock, change access), Trash (restore, delete permanently, empty), Settings (persisted in `localStorage`; the section navigation follows the scroll position), and Profile (`#/profile`, from the profile menu: edit your display name, see your roles, access level and permissions, change your password; user and role administration stays in the desktop app).
- **Security UX**: the header shows the host, its status and its addresses, with a copy button for each address. Address labels depend on how you are connected (`src/utils/connection.ts`): opened on the host (loopback or one of its own IPv4 addresses), localhost is "This Computer"; from another device it is "Host Computer (only on the host)". Network addresses are "Network", and the address in use is marked "Current connection". The profile menu shows your access level. Read-only folders and a "simulated access level" setting disable write actions. Permanent deletes always ask for confirmation.

Press `?` in the app for the full list of keyboard shortcuts.

## Architecture

```
src/
├── app/            App, router (hash), providers
├── components/
│   ├── layout/     AppLayout, Topbar, Sidebar, Breadcrumbs, TransfersPanel
│   ├── files/      FileBrowser (shared core), FileGrid/List, FileCard/Row, DroppableFolder,
│   │               FileToolbar, FileContextMenu, FilePreview, FileIcon
│   ├── drop-zone/  DropZonePanel, DropZoneToolbar, DropZoneBreadcrumbs, DropZoneBrowser
│   ├── dialogs/    DialogHost (confirm, prompt, conflict, folder picker, share, info, shortcuts)
│   └── common/     UI primitives, Menu, Modal, Toaster
├── pages/          one file per route
├── mocks/          static JSON: files, folders, devices, activities, storage, settings, shares
├── services/
│   ├── types.ts    FileService / DeviceService / … interfaces (the contract)
│   ├── mock/       MockFileService etc. + mutable repository (db.ts)
│   ├── api/        ApiFileService etc. (REST, ready for the real backend)
│   └── index.ts    picks the REST services, or (dev:mock) dynamically imports services/mock
├── hooks/          useServiceQuery, useFiles, useDragDrop, fileActions
├── stores/         Zustand: browser (main + Drop Zone nav), ui, settings, dialogs, toasts
├── types/          shared TypeScript models
└── utils/          formatting, file helpers, syntax highlighter, mock media generators
```

- Components never import JSON or call `fetch`. They use the services from `src/services`.
- The mock repository deep-clones the JSON at startup and never mutates the imports. It shifts timestamps so the data always looks recent, and it persists changes to `localStorage`. To start over, use **Settings → Storage → Reset mock data**.
- Every successful mutation emits a change event (`services/events.ts`). `useServiceQuery` refetches when it sees one, so the main browser, the Drop Zone, the sidebar and the pages all stay in sync with one shared data source. Items keep their `id` when moved, and only `parentId` changes.
- `moveItems(itemIds, destinationFolderId, resolution?)` validates the whole selection first and then applies it in one step. It throws `ConflictError` with the list of conflicts, or a `ServiceError` with one reason per problem.

Regenerate the mock filesystem with `node scripts/generate-mocks.mjs`. It is deterministic and also rewrites `shares.json` and `activities.json`.

## API contract (for the Go and Kotlin/Ktor backends)

The REST contract that `ApiFileService` and its sibling services expect is defined once, for all platforms, in [docs/API.md](../../docs/API.md). Use the string `root` as the ID of the top-level folder. Authentication and authorization must be enforced by the server; the access level shown in the UI is informational only.

Project-wide rules: [CONTRIBUTING.md](../../CONTRIBUTING.md).
