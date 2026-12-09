# Lanova web interface: themes

Every folder here is a **theme**: a complete web interface (React + TypeScript + Vite) served by every Lanova host (desktop and Android).

| Theme | Description | Status |
|---|---|---|
| [`indigo/`](indigo/README.md) | The original design. Indigo accent (`#5b5bf0`) on cool slate neutrals, compact and minimal, light and dark, with a Drop Zone and drag and drop. Owns the application code. | Selectable; last-resort fallback |
| [`aurora/`](aurora/README.md) | Glassmorphism: frosted translucent surfaces over a layered indigo / violet / blue aurora backdrop, gradient accents, softer borders and deeper shadows, light and dark. Runs Indigo's application code with its own styles. | **Default** and fallback |
| [`meridian/`](meridian/README.md) | Material-inspired: deep teal and amber tonal palette, navigation drawer that collapses to a rail, tablet rail, mobile bottom navigation, 64 px top app bar, pill buttons, 12/16/28 px shape scale, light and dark. Runs Indigo's application code and replaces layout and UI primitives through component overrides. | Selectable |
| [`neon/`](neon/README.md) | Neon Light: near-white lavender surfaces, violet to magenta accent, cyan and pink light, with a night variant. Contrast is checked in every build. Runs Indigo's application code with its own styles. | Selectable |

## Shared resources (`shared/`)

`web/shared/` is not a theme (it has no `package.json`, so host builds skip it). It holds what every theme uses, whichever theme is active:
- `public/`: icons, `manifest.webmanifest` and `theme-init.js`, copied into every theme's build (written by `branding/generate.mjs`).
- `.env.mock`, `.env.example` (and a local `.env`): the env files of every theme (`envDir`).
- `vite.shared.ts`: build settings imported by every theme's `vite.config.ts`. Every JS, CSS and asset file gets a content hash in its name (`build.rollupOptions.output`), so hosts can cache them and a new build never mixes with an old one; `index.html` keeps its name.

## Rules for themes
- **A theme is presentation only.** All themes use the same REST contract ([docs/API.md](../docs/API.md)), the same data model, and the shared translations in [i18n/](../i18n/README.md). They must not invent backend behaviour.
- **Self-contained build.** Each theme has its own `package.json`, `node_modules` and `dist/`. Paths to shared code go up two levels (`../../i18n`).
- **No duplicated logic.** Themes reuse the application code of `indigo/src` (pages, services, stores, hooks, dialogs). Changes to features are made once in `indigo/src` and reach every theme.
  - Styles only: import `indigo/src` and replace the CSS ([aurora/](aurora/README.md)).
  - Different layout or components: also add **component overrides** ([meridian/](meridian/README.md)). A file at `web/<theme>/src/overrides/<path>` replaces `indigo/src/<path>` wherever it is imported (a small Vite plugin in the theme's `vite.config.ts`). An override must keep the original module's exports and behaviour, and must only change presentation; logic stays in the shared stores and hooks.
- **Same rules everywhere.** The project rules in [CONTRIBUTING.md](../CONTRIBUTING.md) apply to every theme: no hardcoded text, Light/Dark/System preferences, server-side security, mock mode only in development.
- **Adding a theme:** create `web/<name>/` (lowercase letters, digits, dashes), add it to the table above, add its display name and description to `i18n/locales/*/desktop.json` (`settings.webThemes.<name>`) and `android.json`, and update [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md) and [CHANGELOG.md](../CHANGELOG.md).
  - Host builds discover themes automatically: every `web/<theme>/` with a `package.json` is built, and every `web/<theme>/dist` is packaged (desktop: `internal/webui/static/<theme>/`; Android: assets `webui/<theme>/`).
  - The desktop window (`desktop/gui`) imports `web/indigo/src/styles/index.css` for shared design tokens.

## Theme selection (host-controlled)
- **Host default.** The host operator picks the default theme in the host app's settings: desktop **Settings → Web interface** (`lanova.json` → `ui.webTheme`, also `lanova config set ui.webTheme meridian`), Android **Settings → Appearance**. Default `aurora`.
- **Per browser.** Each browser can choose its own theme in the web interface's **Settings → General → Interface theme** (or "Host default"). It is stored in the `lanova_theme` cookie, which the server reads (docs/API.md, `ServerInfo.webThemes`).
- The server decides per page load: a change applies when a browser loads or reloads the page, with no restart. The web Settings page offers "Reload now", disabled while transfers run. Open pages, uploads and downloads are not interrupted; a file missing from the active theme (for example a lazy chunk of a page opened before the switch) is served from the other packaged themes.
- Fallback: an unknown or unpackaged theme falls back to `aurora`, then `indigo`.
- Light / Dark / System stays a per-browser preference, supported by every theme.

## HEIC photos

Only Safari shows HEIC/HEIF images itself. Elsewhere the preview decodes them in the browser with
[`heic-to`](https://github.com/hoppergee/heic-to) (libheif compiled to WebAssembly, LGPL-3.0). It is a
separate chunk of about 3 MB, loaded only when a HEIC file is opened, and can be replaced by rebuilding
with another version of the package. The preview draws the decoded pixels on a canvas (no JPEG step).
Thumbnails come from the host where it can make them (Android 9+, desktop with ffmpeg 7.1+ or the
Windows HEIF Image Extensions); otherwise the browser decodes visible ones itself, two at a time, up to
40 MB per file. WebAssembly needs `'wasm-unsafe-eval'` in the hosts'
`script-src` (JavaScript `eval` stays blocked).
