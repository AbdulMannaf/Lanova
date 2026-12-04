import { create } from 'zustand';
import type { AppSettings } from '../types';
import { settingsService } from '../services';
import { setDateOptions } from '../utils/format';
import { DEFAULT_SETTINGS } from '../config/defaultSettings';
import { i18n } from '../i18n';

interface SettingsStore {
  settings: AppSettings;
  ready: boolean;
  load: () => Promise<void>;
  update: (patch: Partial<AppSettings>) => void;
  reset: () => Promise<void>;
}

const media = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;

export function resolvedTheme(s: AppSettings): 'dark' | 'light' {
  if (s.theme === 'system') return media?.matches ? 'dark' : 'light';
  return s.theme;
}

function apply(s: AppSettings) {
  document.documentElement.classList.toggle('dark', resolvedTheme(s) === 'dark');
  i18n.setLanguage(s.language); // also sets <html lang/dir>; re-renders every useT() consumer
  setDateOptions(s);
}

/** Older builds stored locales such as "en-US"; map them to an available language folder. */
function normalize(s: AppSettings): AppSettings {
  // `appName` was a web setting in older builds; the name now comes from the desktop app.
  delete (s as Partial<AppSettings> & { appName?: string }).appName;
  return { ...s, language: i18n.resolve(s.language), theme: ['light', 'dark', 'system'].includes(s.theme) ? s.theme : 'system' };
}

// Read synchronously so the first paint uses persisted settings.
function initial(): AppSettings {
  try {
    const raw = localStorage.getItem('lanova.settings');
    if (raw) return normalize({ ...DEFAULT_SETTINGS, ...JSON.parse(raw) });
  } catch {
    /* ignore */
  }
  return { ...DEFAULT_SETTINGS };
}

export const useSettings = create<SettingsStore>((set, get) => ({
  settings: initial(),
  ready: false,
  load: async () => {
    const s = normalize(await settingsService.getSettings());
    apply(s);
    set({ settings: s, ready: true });
  },
  update: (patch) => {
    const s = { ...get().settings, ...patch };
    apply(s);
    set({ settings: s });
    void settingsService.saveSettings(s);
  },
  reset: async () => {
    const s = normalize(await settingsService.resetSettings());
    apply(s);
    set({ settings: s });
    await settingsService.saveSettings(s);
  },
}));

apply(useSettings.getState().settings);
media?.addEventListener('change', () => apply(useSettings.getState().settings));
