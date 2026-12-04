import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// The desktop GUI reuses the web interface's design tokens (web/indigo/src/styles/index.css).
export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './',
  // fs.allow: shared styles (../../web/indigo) and translation catalogs (../../i18n).
  server: { fs: { allow: ['..', '../../web/indigo/src/styles', '../../i18n'] } },
});
