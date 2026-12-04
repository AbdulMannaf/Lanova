/**
 * Live server status from `GET /events` (Server-Sent Events, docs/API.md "Live server events").
 *
 * `hello` / `heartbeat` mean the server is up; `shutdown` or a stream error mean it is down.
 * EventSource reconnects by itself, and on the way back online server info is refetched.
 * Mock mode has no server, so it always stays connected.
 *
 * `storage` (a volume was connected, ejected, or access granted/revoked) and `files` (folders whose
 * contents changed, by any client or outside Lanova) refresh the data and notify the user; see
 * docs/API.md "Live server events".
 */
import { create } from 'zustand';
import { API_BASE, USE_MOCK_API } from './index';
import { emitChange, subscribe } from './events';
import { toast } from '../stores/toastStore';
import { useBrowser } from '../stores/browserStore';
import { forgetScans, restoreScans } from '../stores/duplicateStore';
import { forgetTasks, restoreTasks } from '../stores/taskStore';
import { t } from '../i18n';

// This browser's own file operations already refresh the view; don't announce their echoes.
let fromServer = false;
let lastLocalChange = 0;
subscribe((topic) => {
  if (topic === 'files' && !fromServer) lastLocalChange = Date.now();
});
const serverChange = (...topics: Parameters<typeof emitChange>) => {
  fromServer = true;
  try {
    emitChange(...topics);
  } finally {
    fromServer = false;
  }
};

function parse<T>(e: Event): T | null {
  try {
    return JSON.parse((e as MessageEvent<string>).data) as T;
  } catch {
    return null;
  }
}

function onStorage(e: Event) {
  const d = parse<{ change: string; name: string }>(e);
  serverChange('storage', 'files');
  if (!d) return;
  const key = ['mounted', 'ejected', 'granted', 'revoked'].includes(d.change) ? d.change : 'changed';
  (key === 'ejected' || key === 'revoked' ? toast.warning : toast.info)(t(`layout.live.storage.${key}`, { name: d.name }), t('layout.live.storage.hint'));
}

function onFiles(e: Event) {
  const d = parse<{ folderIds: string[] }>(e);
  serverChange('files');
  const ids = new Set(d?.folderIds ?? []);
  const b = useBrowser.getState();
  const open = [b.main.currentFolderId, b.dropzone.isOpen ? b.dropzone.currentFolderId : undefined].some((id) => id && ids.has(id));
  if (open && Date.now() - lastLocalChange > 4000) toast.info(t('layout.live.files.title'), t('layout.live.files.hint'));
}

interface ServerEventsState {
  connected: boolean;
}

export const useServerEvents = create<ServerEventsState>(() => ({ connected: true }));

let source: EventSource | null = null;

function setConnected(connected: boolean) {
  const was = useServerEvents.getState().connected;
  if (was === connected) return;
  useServerEvents.setState({ connected });
  // Back online: server info (addresses, status, start time) may have changed.
  if (connected) emitChange('settings', 'storage', 'devices');
}

/** Opens the event stream (signed-in area only). Safe to call repeatedly. */
export function startServerEvents() {
  void restoreScans();
  void restoreTasks();
  if (USE_MOCK_API || source || typeof EventSource === 'undefined') return;
  const es = new EventSource(`${API_BASE}/events`, { withCredentials: true });
  source = es;
  const up = () => setConnected(true);
  es.addEventListener('hello', up);
  es.addEventListener('heartbeat', up);
  es.addEventListener('shutdown', () => setConnected(false));
  es.addEventListener('storage', onStorage);
  es.addEventListener('files', onFiles);
  es.onopen = up;
  es.onerror = () => setConnected(false);
}

/** Closes the stream (sign-out). */
export function stopServerEvents() {
  forgetScans();
  forgetTasks();
  source?.close();
  source = null;
  useServerEvents.setState({ connected: true });
}
