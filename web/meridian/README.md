# Lanova web interface: Meridian theme

A Material-inspired theme with its own layout and visual identity, in light and dark (Light / Dark / System per browser).

## Design

- **Palette:**
  - deep teal primary (`#006a6a` light / `#80d5d2` dark);
  - teal-tinted tonal surfaces;
  - warm amber tertiary for the account avatar;
  - Material error, success and warning tones.
- **Layout:**
  - Desktop (≥1024 px): a navigation drawer with pill indicators, recent tasks and a storage card. It collapses to an 80 px navigation rail (menu button or Ctrl+B).
  - Tablet (640–1023 px): a navigation rail; its menu button opens the full drawer.
  - Phone (<640 px): a bottom navigation bar (Overview, All files, Recent, Starred, More). "More" opens the drawer with every destination, tasks and storage.
  - The page content sits in a rounded surface pane beside the navigation.
- **Top app bar:** 64 px. On the left, the app name and a server chip (status and host on wide screens, primary address, every address, copy). On the right, icon actions: devices, tasks, Drop Zone, theme, settings, and the account menu (profile, theme, language, devices, shortcuts, sign out).
- **Components:**
  - pill-shaped filled, tonal, outlined and text buttons;
  - 40 px icon buttons and Material switches;
  - outlined 40 px inputs;
  - elevated menus and dialogs;
  - a shape scale of 12 / 16 / 28 px, state layers and Material motion easing;
  - a larger type scale on the Roboto / Segoe UI system font (nothing downloaded, works offline).

## How it is built

Meridian has no application logic of its own:
- `src/main.tsx` starts the Indigo theme's app (`@indigo` = `../indigo/src`).
- `src/overrides/<path>` replaces `../indigo/src/<path>` wherever that module is imported. This is done by the `lanova-indigo-overrides` plugin in `vite.config.ts`.
- Overrides keep the original exports and behaviour, and change presentation only:
  - `components/layout/AppLayout.tsx`: the shell (adds the bottom navigation and the content pane);
  - `components/layout/Topbar.tsx`: the top app bar;
  - `components/layout/Sidebar.tsx`: the drawer, rail and bottom navigation;
  - `components/common/ui.tsx`: Button, IconButton, Input, Select, Switch, Badge, Progress, Card, PageHeader and the other primitives.
- `src/styles/meridian.css` imports Indigo's base styles and sets the Material tokens, shapes and elevation.

Everything else is Indigo's code, unchanged: pages, the file browser, drag and drop, the Drop Zone, uploads, downloads, previews, search, sorting, filters, dialogs, settings and stores. When an Indigo module that has an override changes its exports, update the override too.

## Commands

```bash
npm ci
npm run dev        # http://localhost:5175, proxies /api to http://localhost:7468
npm run dev:mock   # in-browser mock backend
npm run build      # translation check, type-check, dist/
```

`web/indigo` must have its `node_modules` installed.
