/**
 * This browser's own web interface theme (docs/API.md → ServerInfo.webThemes).
 * Stored in the `lanova_theme` cookie, which the server reads when it serves a page,
 * so the choice works for every theme and applies on the next page load.
 * No cookie = follow the host's default theme.
 */
const COOKIE = 'lanova_theme';

export function browserWebTheme(): string | null {
  const m = document.cookie.match(/(?:^|;\s*)lanova_theme=([a-z0-9-]+)/);
  return m ? m[1] : null;
}

export function setBrowserWebTheme(id: string | null) {
  document.cookie = id
    ? `${COOKIE}=${id}; Path=/; Max-Age=34560000; SameSite=Strict`
    : `${COOKIE}=; Path=/; Max-Age=0; SameSite=Strict`;
}

/** The cookie as it was when this page loaded, i.e. what the server used for this page. */
const AT_LOAD = typeof document !== 'undefined' ? browserWebTheme() : null;

/** Theme the server serves for a cookie value (cookie if packaged, else the host default). */
export function effectiveWebTheme(available: string[], hostDefault: string, own: string | null = browserWebTheme()): string {
  return own && available.includes(own) ? own : hostDefault;
}

/** Theme this page was loaded with. */
export const loadedWebTheme = (available: string[], hostDefault: string) => effectiveWebTheme(available, hostDefault, AT_LOAD);
