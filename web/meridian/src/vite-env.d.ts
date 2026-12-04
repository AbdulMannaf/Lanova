/// <reference types="vite/client" />
interface ImportMetaEnv {
  /** Dev only: 'true' runs the in-browser mock backend. Ignored by production builds. */
  readonly VITE_USE_MOCK_API?: string;
  /** Optional API base URL; defaults to `${window.location.origin}/api`. */
  readonly VITE_API_BASE_URL?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
