// Build settings shared by every web theme (web/README.md). Paths are relative to a theme's
// folder; all themes are siblings of web/shared.

/** Static files (icons, manifest, theme-init.js) and env files used by every theme. */
export const sharedDirs = { publicDir: '../shared/public', envDir: '../shared' } as const;

/**
 * Production output: every JS, CSS and asset file carries a content hash in its name, so hosts can
 * cache assets forever and a new build is never mixed with an old one. index.html stays unhashed.
 */
export const sharedBuild = {
  chunkSizeWarningLimit: 900,
  rollupOptions: {
    output: {
      entryFileNames: 'assets/[name]-[hash].js',
      chunkFileNames: 'assets/[name]-[hash].js',
      assetFileNames: 'assets/[name]-[hash][extname]',
    },
  },
};
