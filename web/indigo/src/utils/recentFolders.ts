/**
 * Folder history kept in this browser (localStorage), newest first: folders opened in the file
 * browser ("Recently visited folders") and folders chosen in Move to / Copy to ("Recent
 * destinations"). Ids may change when a folder is renamed or moved (ADR-11), so readers check
 * every entry against the host and drop the ones that no longer exist.
 */
import type { FileItem } from '../types';
import { fileService } from '../services';

export interface RecentFolder {
  id: string;
  name: string;
  /** ISO time of the last visit or choice. */
  at: string;
}

export type FolderHistory = 'visited' | 'destinations';

const KEYS: Record<FolderHistory, string> = { visited: 'lanova.recentFolders', destinations: 'lanova.recentDestinations' };
const MAX: Record<FolderHistory, number> = { visited: 50, destinations: 10 };

export function readFolderHistory(kind: FolderHistory): RecentFolder[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEYS[kind]) ?? '[]');
    return Array.isArray(v) ? v.filter((e) => e && typeof e.id === 'string' && typeof e.name === 'string') : [];
  } catch {
    return [];
  }
}

function write(kind: FolderHistory, list: RecentFolder[]) {
  try {
    localStorage.setItem(KEYS[kind], JSON.stringify(list.slice(0, MAX[kind])));
  } catch {
    /* storage full or blocked: history is optional */
  }
}

/** Puts a folder at the top of the history (moving it up when it is already listed). */
export function rememberFolder(kind: FolderHistory, folder: { id: string; name: string }) {
  const rest = readFolderHistory(kind).filter((e) => e.id !== folder.id);
  write(kind, [{ id: folder.id, name: folder.name, at: new Date().toISOString() }, ...rest]);
}

export function forgetFolders(kind: FolderHistory, ids?: string[]) {
  write(kind, ids ? readFolderHistory(kind).filter((e) => !ids.includes(e.id)) : []);
}

/**
 * The history's folders as they are on the host now, newest first. Entries the host no longer
 * has (deleted, renamed, moved, or no longer shared) are removed from the history.
 */
export async function loadFolderHistory(kind: FolderHistory, limit?: number): Promise<FileItem[]> {
  const list = readFolderHistory(kind).slice(0, limit ?? MAX[kind]);
  const found = await Promise.allSettled(list.map((e) => fileService.getFileById(e.id)));
  const gone = list.filter((_, i) => found[i].status === 'rejected' || (found[i] as PromiseFulfilledResult<FileItem>).value.isTrashed).map((e) => e.id);
  if (gone.length) forgetFolders(kind, gone);
  return found.flatMap((r) => (r.status === 'fulfilled' && r.value.type === 'folder' && !r.value.isTrashed ? [r.value] : []));
}
