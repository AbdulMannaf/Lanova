# Lanova translations (i18n)

All user interfaces share one set of translation files and one small runtime:

- the web interface (`web/indigo/`)
- the desktop host window (`desktop/gui/`)
- future hosts such as Android

Languages: **English (`en`, default)** and **Hindi (`hi`)**.

## Folder structure

```
i18n/
├── README.md              this file
├── runtime/i18n.ts        framework-free runtime (lookup, {{params}}, plurals, fallback, Intl locale)
├── scripts/check.mjs      completeness check, run by every UI build
└── locales/
    ├── en/                one folder per language; the folder name is the language code
    │   ├── meta.json      { code, name, nativeName, intl, dir }
    │   ├── common.json    shared words: actions, states, file kinds, units, theme, errors…
    │   ├── desktop.json   desktop host window (desktop/gui) only
    │   ├── android.json   Android host native UI only (generated into res/values*/strings.xml)
    │   ├── layout.json    web: sidebar, top bar, transfers/tasks panel
    │   ├── auth.json      web: sign-in page
    │   ├── files.json     web: file browser, toolbar, context menu, preview
    │   ├── dropzone.json  web: Drop Zone panel
    │   ├── actions.json   web: file-operation messages and toasts
    │   ├── tasks.json     web: background tasks (move, copy, trash, archives…)
    │   ├── duplicates.json web: duplicate scans and their review
    │   ├── dialogs.json   web: dialogs (confirm, conflict, share, properties, shortcuts…)
    │   ├── service.json   web: errors from the data services
    │   ├── pages.json     web: Overview, Volumes, Recent, Starred, Shared, Devices, Trash
    │   └── settings.json  web: Settings page
    └── hi/                same file names and keys as en/
```

- **English is the source of truth.** Every other language has the same files and keys.
- **Namespace = file name = first key segment.** For example, `t('files.toolbar.newFolder')` reads `toolbar.newFolder` from `files.json`.
- **Which app loads what:**
  - The web interface bundles every namespace except `desktop.json` and `android.json`.
  - The Android app turns `android.json` into string resources at build time (keys flattened with `_`, `{{name}}` → `%1$s`).
  - The desktop window bundles only `meta.json`, `common.json` and `desktop.json`.
  - A new namespace for a new screen is just a new file. Add it to an app's glob in `src/i18n.ts` only if that app filters files.
- **Languages are discovered from the folders**, through `meta.json` and Vite `import.meta.glob`. No code lists them.

## Adding a language (no code changes)

1. Copy `locales/en/` to `locales/<code>/`, using a BCP 47 base code such as `ta`, `bn`, `mr` or `pt-BR`.
2. Edit `meta.json`:
   ```json
   { "code": "ta", "name": "Tamil", "nativeName": "தமிழ்", "intl": "ta-IN", "dir": "ltr" }
   ```
   - `code` must equal the folder name.
   - `nativeName` is what language pickers show.
   - `intl` is the locale used for numbers and dates.
   - `dir` is `rtl` for right-to-left scripts.
3. Translate the values. Keep every key, and keep the `{{placeholders}}` unchanged.
4. Run `node i18n/scripts/check.mjs`. It reports missing or extra keys and changed placeholders.
5. If the script is not covered by the bundled fonts (Latin + Devanagari), add a font. See [Fonts](#fonts).
6. Rebuild. The language appears in every language picker.

## Writing keys and strings

- **Keys:** camelCase, nested by screen or component, for example `pages.trash.emptyConfirm.title`. Keep keys stable; renaming one means updating every language.
- **Placeholders:** `{{name}}`. Numbers are formatted for the active locale.
- **Plurals:** use an object of `Intl.PluralRules` categories, chosen by `count`:
  ```json
  "selected": { "one": "{{count}} item selected", "other": "{{count}} items selected" }
  ```
  `other` is required. Add `zero`, `two`, `few` or `many` where a language needs them.
- **Whole sentences:** never build a sentence from separate translated pieces. Use one key with placeholders.
- **What not to translate:**
  - user data: file names, device and host names
  - addresses and paths
  - key names such as Ctrl or ⌘
  - technical tokens such as PDF, ZIP, URL and IPv4
  - the product name "Lanova"
- **Stable ids are never shown.** Activity types, permissions and similar ids are looked up as keys, for example `desktop.activity.types.server.start`.

## Using translations in code

| Where | How |
|---|---|
| React component (web) | `const { t } = useT();` from `web/indigo/src/i18n.ts` (re-renders on language change) |
| Non-React code (web) | `import { t } from '../i18n'` and call it **when needed**, never in module-level constants |
| Desktop window | `useT()` / `t` from `desktop/gui/src/i18n.ts` |
| Go errors shown in the desktop window | return `uierr` errors with a key; the GUI translates `desktop.errors.<key>` and falls back to the Go message |
| Dates, relative times, numbers, sizes | `formatDate`, `relativeTime`, `formatBytes`, `i18n.number` (they use `meta.intl`) |

Missing keys fall back to English, then to the key itself. In development a console warning is shown.

## Preferences

| | Language | Theme | Stored in |
|---|---|---|---|
| Web interface | default `en` | default `system` (Light / Dark / System) | the browser (`localStorage`, `lanova.settings`), per browser |
| Desktop window | default `en` | default `system` | `lanova.json` → `ui.language`, `ui.theme` (also `lanova config set ui.language hi`) |

Both apply immediately without a restart. "System" follows the OS light/dark mode live.

## Fonts

- Hindi uses **Noto Sans Devanagari** (`@fontsource/noto-sans-devanagari`, SIL Open Font License). It is bundled with the web build, so it works offline on every client device.
- The font is loaded from `web/indigo/src/styles/index.css` with a Devanagari-only `unicode-range`, so browsers download it only when Devanagari text appears.
- Line height is increased slightly for `lang="hi-IN"`.
- For another script, add the matching `@fontsource/*` subset next to it and include the family in `--font-sans`.

## Not translated yet

- CLI output and server log messages are English: they are operator tools, and logs must stay greppable.
- Native error boxes shown before the desktop window opens are also English.
- REST API errors (`{ message }`) are English. As each feature stage lands, they gain stable `code`s so the web UI can translate them.
