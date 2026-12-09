/**
 * "Clear list" for Recent Files. The list comes from the host's activity log, which the browser
 * cannot change, so clearing hides the current entries in this browser only (like Recent
 * Folders). A file opened or changed again afterwards shows up again.
 */
import type { FileItem } from '../types';

const KEY = 'lanova.recentFilesCleared';

interface Cleared {
  /** ISO time of the last "Clear list". */
  at: string;
  ids: string[];
}

function read(): Cleared | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    return v && typeof v.at === 'string' && Array.isArray(v.ids) ? v : null;
  } catch {
    return null;
  }
}

const touched = (i: FileItem) => Math.max(Date.parse(i.accessedAt ?? '') || 0, Date.parse(i.modifiedAt) || 0);

/** The items without those hidden by the last "Clear list" (unless used again since). */
export function withoutCleared(items: FileItem[]): FileItem[] {
  const c = read();
  if (!c) return items;
  const ids = new Set(c.ids);
  const at = Date.parse(c.at);
  return items.filter((i) => !ids.has(i.id) || touched(i) > at);
}

export function clearRecentFiles(items: FileItem[]) {
  const prev = read();
  const ids = new Set([...(prev?.ids ?? []), ...items.map((i) => i.id)]);
  try {
    // Ids of files no longer listed are dropped over time; a few hundred stay cheap.
    localStorage.setItem(KEY, JSON.stringify({ at: new Date().toISOString(), ids: [...ids].slice(-500) }));
  } catch {
    /* storage blocked: nothing to hide */
  }
}
