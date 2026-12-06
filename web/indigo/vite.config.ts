import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { sharedBuild, sharedDirs } from '../shared/vite.shared';

// Dev only: the Lanova backend the dev server proxies /api to (same origin, so cookies work).
const DEV_BACKEND = 'http://localhost:7468';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './',
  ...sharedDirs,
  // fs.allow: translation catalogs live in the shared i18n folder at the repo root (../../i18n).
  server: {
    host: true,
    port: 5173,
    fs: { allow: ['../..'] },
    proxy: { '/api': { target: DEV_BACKEND, changeOrigin: false } },
  },
  build: sharedBuild,
});
