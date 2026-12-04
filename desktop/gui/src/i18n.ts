/**
 * Desktop window i18n binding. Uses the shared runtime and catalogs in i18n/ (see i18n/README.md):
 * only meta.json, common.json and desktop.json are bundled into the desktop window.
 */
import { useSyncExternalStore } from 'react';
import { I18n } from '../../../i18n/runtime/i18n';

const modules = import.meta.glob(['../../../i18n/locales/*/meta.json', '../../../i18n/locales/*/common.json', '../../../i18n/locales/*/desktop.json'], {
  eager: true,
  import: 'default',
});

export const i18n = new I18n(modules, import.meta.env.DEV);
export const t = i18n.t;

export function useT() {
  useSyncExternalStore(i18n.subscribe, i18n.getVersion);
  return { t: i18n.t, lang: i18n.language, i18n };
}
