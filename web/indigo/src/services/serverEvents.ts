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
import { useUi } from '../stores/uiStore';
import { forgetScans, restoreScans } from '../stores/duplicateStore';
import { forgetTasks, restoreTasks } from '../stores/taskStore';
import { t } from '../i18n';

// This browser's own file operations (uploads, copy/move, delete, rename, create, extract,
// compress…) already refresh the view; their echoes from the host refresh silently. Only changes
// made elsewhere (another device, other software on the host) are announced.
const OWN_ECHO_MS = 8000;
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

/**
 * True while this browser is changing files: one of its uploads or host tasks is running, or one of
 * its changes finished in the last few seconds (the host's folder watcher reports with a delay).
 */
function ownActivity() {
  const now = Date.now();
  return ownRunning() || now - Math.max(lastLocalChange, lastOwnTransfer) < OWN_ECHO_MS;
}
const ownRunning = () => useUi.getState().transfers.some((x) => (x.kind === 'upload' || x.kind === 'task') && (x.status === 'running' || x.status === 'paused'));
// Progress updates arrive continuously while an upload or task runs, so this ends up close to the
// moment the last one finished.
let lastOwnTransfer = 0;
useUi.subscribe((s, prev) => {
  if (s.transfers !== prev.transfers && (ownRunning() || prev.transfers.some((x) => (x.kind === 'upload' || x.kind === 'task') && x.status === 'running'))) lastOwnTransfer = Date.now();
});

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
  if (open && !ownActivity()) toast.info(t('layout.live.files.title'), t('layout.live.files.hint'));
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
  // A host shutdown was scheduled, started counting down or was cancelled: refresh ServerInfo.
  es.addEventListener('hostShutdown', () => emitChange('settings'));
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
