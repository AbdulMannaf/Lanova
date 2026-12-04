import { useMemo } from 'react';
import { fileService } from '../services';
import { useServiceQuery } from './useServiceQuery';
import type { DateFilter, FileItem, FileKind, SortDirection, SortField } from '../types';
import { getFileKind, sortItems } from '../utils/files';
import { useSettings } from '../stores/settingsStore';

export const useFolderContents = (folderId: string | null) => useServiceQuery(() => fileService.getFiles(folderId), [folderId], ['files']);

export const useFolderPath = (folderId: string | null) => useServiceQuery(() => fileService.getFolderPath(folderId), [folderId], ['files']);

const DAY = 86400000;
export function matchesDate(iso: string, f: DateFilter): boolean {
  if (f === 'any') return true;
  const t = Date.parse(iso);
  const n = Date.now();
  if (f === 'today') {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return t >= d.getTime();
  }
  if (f === 'week') return t >= n - 7 * DAY;
  if (f === 'month') return t >= n - 30 * DAY;
  if (f === 'year') return t >= n - 365 * DAY;
  return t < n - 365 * DAY;
}

/** Client-side filter + sort for a loaded folder. */
export function useFilteredItems(items: FileItem[] | undefined, o: { query: string; kinds: FileKind[]; date: DateFilter; sortField: SortField; sortDir: SortDirection }) {
  const showHidden = useSettings((s) => s.settings.showHiddenFiles);
  return useMemo(() => {
    if (!items) return [];
    const q = o.query.trim().toLowerCase();
    const filtered = items.filter(
      (i) => (showHidden || !i.name.startsWith('.')) && (!q || i.name.toLowerCase().includes(q)) && (!o.kinds.length || o.kinds.includes(getFileKind(i))) && matchesDate(i.modifiedAt, o.date),
    );
    return sortItems(filtered, o.sortField, o.sortDir);
  }, [items, showHidden, o.query, o.kinds, o.date, o.sortField, o.sortDir]);
}
