/**
 * Desktop window preferences (language, theme) and the web interface theme (ui.webTheme). Persisted by the Go side in lanova.json
 * (ui.language / ui.theme), applied immediately without a restart.
 */
import { useSyncExternalStore } from 'react';
import { bridge, type Preferences, type ThemePref } from './bridge';
import { i18n } from './i18n';

const media = window.matchMedia('(prefers-color-scheme: dark)');
let prefs: Preferences = { language: 'en', theme: 'system', appName: '', webTheme: 'aurora' };
const listeners = new Set<() => void>();

function apply(p: Preferences) {
  prefs = { language: i18n.resolve(p.language), theme: (['light', 'dark', 'system'] as ThemePref[]).includes(p.theme) ? p.theme : 'system', appName: p.appName ?? '', webTheme: p.webTheme || 'aurora' };
  const dark = prefs.theme === 'dark' || (prefs.theme === 'system' && media.matches);
  document.documentElement.classList.toggle('dark', dark);
  i18n.setLanguage(prefs.language);
  document.title = displayName();
  listeners.forEach((l) => l());
}

/** The configured application name, or the product name. */
export const displayName = () => prefs.appName.trim() || i18n.t('common.appName');

// "System" follows the OS live.
media.addEventListener('change', () => apply(prefs));

/** Loads saved preferences before the first render (falls back to English + System). */
export async function loadPreferences() {
  try {
    apply(await bridge.Preferences());
  } catch {
    apply(prefs);
  }
}

export async function savePreferences(patch: Partial<Preferences>) {
  const next = { ...prefs, ...patch };
  apply(next); // instant feedback
  apply(await bridge.SavePreferences(next));
}

export function usePreferences() {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => prefs,
  );
}
