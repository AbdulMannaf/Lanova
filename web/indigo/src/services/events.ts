/**
 * Tiny change bus. Services emit a topic after successful mutations;
 * data hooks subscribe and refetch, so every panel (main browser, Drop Zone,
 * sidebar, pages) stays in sync with the single shared data source.
 */
export type DataTopic = 'files' | 'devices' | 'shares' | 'activity' | 'storage' | 'settings';

type Listener = (topic: DataTopic) => void;
const listeners = new Set<Listener>();
const versions: Record<DataTopic, number> = { files: 0, devices: 0, shares: 0, activity: 0, storage: 0, settings: 0 };

export function emitChange(...topics: DataTopic[]) {
  for (const t of topics) versions[t]++;
  for (const t of topics) listeners.forEach((l) => l(t));
}

export function subscribe(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export const getVersion = (t: DataTopic) => versions[t];
