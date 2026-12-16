/**
 * Uploads that have not finished, kept in this browser (localStorage) so they can be continued
 * after the page was closed or reloaded. The host keeps what it already received for a while
 * (docs/API.md "Chunked uploads"); the browser cannot reopen a file by itself, so the user picks
 * the same files again and they are matched by name and size (some phone browsers report the time
 * the file was picked instead of when it was changed, so the date is not compared).
 */
export interface PendingUpload {
  /** Upload session id on the host. */
  id: string;
  /** Destination folder id (null = top level). */
  parentId: string | null;
  /** Name or relative path in the destination. */
  name: string;
  size: number;
  lastModified: number;
  chunkSize: number;
  /** When the upload started (ms). */
  at: number;
}

const KEY = 'lanova.pendingUploads';
/** Older entries are dropped: the host has removed their data by then. */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function readPendingUploads(): PendingUpload[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    const now = Date.now();
    return Array.isArray(v) ? v.filter((e) => e && typeof e.id === 'string' && typeof e.size === 'number' && now - e.at < MAX_AGE_MS) : [];
  } catch {
    return [];
  }
}

function write(list: PendingUpload[]) {
  try {
    if (list.length) localStorage.setItem(KEY, JSON.stringify(list));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage full or blocked: uploads still work, they just can't be continued after a reload */
  }
}

export function addPendingUploads(list: PendingUpload[]) {
  const ids = new Set(list.map((e) => e.id));
  write([...readPendingUploads().filter((e) => !ids.has(e.id)), ...list]);
}

export function removePendingUploads(ids: string[]) {
  if (!ids.length) return;
  const gone = new Set(ids);
  write(readPendingUploads().filter((e) => !gone.has(e.id)));
}

/** The base name of a pending upload (a folder upload keeps its relative path). */
export const pendingBaseName = (e: PendingUpload) => e.name.split('/').pop() ?? e.name;

/** Whether a picked file is the one a pending upload was started with. */
export const matchesPending = (e: PendingUpload, f: File) => f.name === pendingBaseName(e) && f.size === e.size;
