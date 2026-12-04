import type { AppSettings } from '../types';

/** Per-browser preference defaults. Not server data; safe to bundle in every build. */
export const DEFAULT_SETTINGS: AppSettings = {
  language: 'en',
  theme: 'system',
  defaultView: 'grid',
  dateFormat: 'medium',
  timeFormat: '24h',
  showHiddenFiles: false,
  confirmBeforeTrash: false,
  detectTypeMismatch: true,
};
