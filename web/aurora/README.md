# Lanova web interface: Aurora theme

A glassmorphism theme: frosted, translucent surfaces (sidebar, top bar, cards, panels, menus, dialogs) over a layered indigo / violet / blue aurora backdrop. It adds gradient accents, soft borders, deeper shadows, larger radii and smooth transitions, in light and dark variants (Light / Dark / System, chosen per browser).

## How it is built

Aurora is **presentation only**. It contains no application code of its own:

- `src/main.tsx` starts the Indigo theme's app (`../indigo/src`: components, pages, services, stores, i18n). Every feature therefore stays identical to Indigo, including:
  - file management, drag and drop, the Drop Zone
  - uploads and downloads
  - previews, search, sorting, navigation
  - dialogs and settings
- `src/styles/aurora.css` imports Indigo's base styles (Tailwind, tokens, fonts) and overrides the colour tokens and the surface styling.
- `vite.config.ts` deduplicates dependencies (one React copy). It takes the public files (icons, manifest, `theme-init.js`), `.env.mock` and the shared build settings from `../shared` (see web/README.md).

Indigo itself is never modified by this theme.

## Commands

```bash
npm ci
npm run dev        # http://localhost:5174, proxies /api to http://localhost:7468
npm run dev:mock   # in-browser mock backend
npm run build      # translation check, type-check, dist/
```

`web/indigo` must have its `node_modules` installed too, because the shared sources resolve their types from there.

Hosts serve this theme when the operator selects **Aurora** in the host app's settings. See [../README.md](../README.md#theme-selection-host-controlled).
