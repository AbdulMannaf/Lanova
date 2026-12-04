/**
 * Web interface i18n binding. Catalogs: i18n/locales/<code>/*.json (see i18n/README.md).
 *
 * - React components: `const { t } = useT();`  (re-renders when the language changes)
 * - Non-React code (actions, toasts, helpers): `import { t } from '../i18n'` and call it at use time;
 *   never store a translated string in a module-level constant.
 */
import { useSyncExternalStore } from 'react';
import { I18n } from '../../../i18n/runtime/i18n';

// The desktop host's own window strings (desktop.json) are not needed here.
const modules = import.meta.glob(['../../../i18n/locales/*/*.json', '!../../i18n/locales/*/desktop.json', '!../../i18n/locales/*/android.json'], { eager: true, import: 'default' });

export const i18n = new I18n(modules, import.meta.env.DEV);
export const t = i18n.t;

export function useT() {
  useSyncExternalStore(i18n.subscribe, i18n.getVersion);
  return { t: i18n.t, lang: i18n.language, meta: i18n.meta, i18n };
}
