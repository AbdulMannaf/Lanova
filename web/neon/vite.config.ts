import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Neon Light is a presentation-only theme (web/README.md): it runs the Indigo theme's application code
// (../indigo/src: components, pages, services, stores) unchanged and replaces only the styles.
// Dependencies are deduplicated so files under ../indigo/src use this theme's single React copy.
const DEV_BACKEND = 'http://localhost:7468';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './',
  // Shared static files (icons, manifest, theme-init.js) and .env.mock come from the Indigo theme.
  publicDir: '../indigo/public',
  envDir: '../indigo',
  resolve: {
    dedupe: ['react', 'react-dom', 'react-router-dom', 'zustand', 'lucide-react', 'pdfjs-dist', '@fontsource/noto-sans-devanagari'],
  },
  server: {
    host: true,
    port: 5176,
    fs: { allow: ['../..'] },
    proxy: { '/api': { target: DEV_BACKEND, changeOrigin: false } },
  },
  build: { chunkSizeWarningLimit: 900 },
});
