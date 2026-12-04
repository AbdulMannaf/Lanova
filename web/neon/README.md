# Lanova web interface: Neon Light theme

A neon-inspired theme designed light first: near-white lavender surfaces, a violet to magenta accent, and cyan and pink light in the page corners, under the top bar and around focused controls. A dark "night" variant follows the usual Light / Dark / System choice.

- **Presentation only**, built like [Aurora](../aurora/README.md): `src/main.tsx` starts Indigo's application code and `src/styles/neon.css` overrides tokens and surfaces.
- **Readable by design:** neon hues are decoration, never text. `scripts/contrast.mjs` runs in every build and fails it when a colour pair drops below WCAG AA (4.5:1 for text, 3:1 for outlines), light or dark. `prefers-contrast: more` removes the backdrop and strengthens the lines.

```bash
npm ci
npm run dev        # http://localhost:5176, proxies /api to http://localhost:7468
npm run dev:mock   # in-browser mock backend
npm run build      # translation check, contrast check, type-check, dist/
```

`web/indigo` must have its `node_modules` installed.
