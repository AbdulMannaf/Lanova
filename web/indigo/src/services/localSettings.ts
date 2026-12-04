import type { AppSettings } from '../types';
import type { SettingsService } from './types';
import { DEFAULT_SETTINGS } from '../config/defaultSettings';
import { emitChange } from './events';

export const SETTINGS_KEY = 'lanova.settings';

/** Settings are a per-browser preference (localStorage) in every mode; there is no API route. */
export class LocalSettingsService implements SettingsService {
  async getSettings(): Promise<AppSettings> {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
    } catch {
      /* ignore */
    }
    return { ...DEFAULT_SETTINGS };
  }
  async saveSettings(s: AppSettings) {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
    } catch {
      /* ignore */
    }
    emitChange('settings');
  }
  async resetSettings() {
    try {
      localStorage.removeItem(SETTINGS_KEY);
    } catch {
      /* ignore */
    }
    return { ...DEFAULT_SETTINGS };
  }
}
