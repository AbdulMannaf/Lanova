import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Meridian is a Material-inspired theme (web/README.md). It runs the Indigo theme's application
// code (../indigo/src) and replaces whole presentation components: any file at
// src/overrides/<path> is used instead of ../indigo/src/<path> wherever that module is imported.
// Overrides keep the original module's exports, so pages, stores and services stay shared.
const here = path.dirname(fileURLToPath(import.meta.url));
const INDIGO_SRC = path.resolve(here, '../indigo/src');
const OVERRIDES = path.resolve(here, 'src/overrides');
const DEV_BACKEND = 'http://localhost:7468';

function indigoOverrides(): Plugin {
  return {
    name: 'lanova-indigo-overrides',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer || source.startsWith('\0')) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolved || resolved.external) return null;
      const file = path.normalize(resolved.id.split('?')[0]);
      const rel = path.relative(INDIGO_SRC, file);
      if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
      const override = path.join(OVERRIDES, rel);
      return existsSync(override) ? override : null;
    },
  };
}

export default defineConfig({
  plugins: [indigoOverrides(), react(), tailwindcss()],
  base: './',
  // Shared static files (icons, manifest, theme-init.js) and .env.mock come from the Indigo theme.
  publicDir: '../indigo/public',
  envDir: '../indigo',
  resolve: {
    alias: { '@indigo': INDIGO_SRC },
    dedupe: ['react', 'react-dom', 'react-router-dom', 'zustand', 'lucide-react', 'pdfjs-dist', '@fontsource/noto-sans-devanagari'],
  },
  server: {
    host: true,
    port: 5175,
    fs: { allow: ['../..'] },
    proxy: { '/api': { target: DEV_BACKEND, changeOrigin: false } },
  },
  build: { chunkSizeWarningLimit: 900 },
});
