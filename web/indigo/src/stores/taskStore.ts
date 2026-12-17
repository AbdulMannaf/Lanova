/**
 * Background file tasks on the host (docs/API.md "Background tasks"): move, copy, trash, delete,
 * empty Trash, extract and compress. They are started here, polled while active and mirrored into
 * the shared task list (uiStore.transfers) with their real progress; they can be cancelled there.
 */
import { taskService } from '../services';
import { emitChange } from '../services/events';
import { ConflictError, errorMessage } from '../services/errors';
import type { HostTask, TaskRequest } from '../types';
import { formatBytes } from '../utils/files';
import { forgetBrowserTransfers, restoreBrowserTransfers, setClearHandler, setTaskControl, useUi, type Transfer } from './uiStore';
import { storageService } from '../services';
import { useBrowser } from './browserStore';
import { useAuth } from './authStore';
import { toast } from './toastStore';
import { t } from '../i18n';
import { resolveInfo, type InfoPart } from './taskInfo';

const taskId = (id: string) => `task:${id}`;
const active = (s: HostTask) => s.status === 'queued' || s.status === 'running';

interface Pending {
  task: HostTask;
  title: string;
  onDone?: (task: HostTask) => void;
  /** Called once the task has ended in any way (done, failed or cancelled). */
  onEnd?: (task: HostTask) => void;
}
const tracked = new Map<string, Pending>();

function detail(s: HostTask): string {
  if (s.status === 'queued') return t('tasks.state.queued');
  if (s.status === 'cancelled') return t('tasks.state.cancelled');
  if (s.status === 'error') return s.error ?? t('tasks.state.error');
  if (!s.total) return t('tasks.state.preparing');
  return s.unit === 'bytes'
    ? t('layout.tasks.progress', { loaded: formatBytes(s.processed), total: formatBytes(s.total) })
    : t('tasks.state.items', { processed: s.processed, total: s.total });
}

function toTransfer(s: HostTask, title: string): Transfer {
  const pct = s.status === 'done' ? 100 : s.total ? (s.processed / s.total) * 100 : 0;
  const status = s.status === 'queued' ? 'running' : s.status;
  return { id: taskId(s.id), kind: 'task', taskType: s.type, taskId: s.id, name: title, detail: detail(s), total: 100, loaded: pct, status, startedAt: Date.parse(s.startedAt), error: s.error ?? undefined };
}

function apply(s: HostTask) {
  const p = tracked.get(s.id);
  const title = p?.title ?? t(`tasks.title.${s.type}`, { name: s.name });
  useUi.getState().upsertTransfer(toTransfer(s, title));
  const wasActive = p ? active(p.task) : true;
  if (p) p.task = s;
  if (!wasActive || active(s)) return;
  // Finished: the folders on screen are refreshed and the user is told.
  emitChange('files', 'storage', 'activity');
  p?.onEnd?.(s);
  if (s.status === 'done') {
    if (s.resultIds.length) useUi.getState().flash(s.resultIds);
    p?.onDone?.(s);
    if (!p?.onDone) toast.success(t(`tasks.done.${s.type}`, { name: s.name }));
  } else if (s.status === 'error') {
    toast.error(t(`tasks.failed.${s.type}`, { name: s.name }), s.error ?? undefined);
  }
}

let timer = 0;
let session = 0;

function schedule() {
  window.clearTimeout(timer);
  if ([...tracked.values()].some((p) => active(p.task))) timer = window.setTimeout(() => void poll(), 700);
}

async function poll() {
  const mine = session;
  try {
    const list = await taskService.getTasks();
    if (mine !== session) return;
    for (const s of list) if (tracked.has(s.id) || active(s)) apply(s);
    // The host restarted: its tasks are gone.
    for (const [id, p] of tracked) if (active(p.task) && !list.some((s) => s.id === id)) apply({ ...p.task, status: 'error', error: t('tasks.lost') });
  } catch {
    /* offline: try again */
  }
  if (mine === session) schedule();
}

/**
 * Starts a task. Returns once it is accepted by the host (not when it finishes), so the caller can
 * clear the selection and the user can keep working. onDone replaces the default "done" toast.
 */
export async function runTask(req: TaskRequest, title: string, onDone?: (task: HostTask) => void, info?: InfoPart[], onEnd?: (task: HostTask) => void): Promise<HostTask | null> {
  // Paths are read first: once a move or delete runs they change or are gone.
  const details = info?.length ? await resolveInfo(info) : null;
  try {
    const s = await taskService.startTask(req);
    tracked.set(s.id, { task: { ...s, status: 'queued' }, title, onDone, onEnd });
    apply(s);
    if (details) useUi.getState().setTransferInfo(taskId(s.id), details);
    schedule();
    return s;
  } catch (e) {
    // Name clashes are the caller's to ask about (new names or replace).
    if (e instanceof ConflictError) throw e;
    toast.error(t(`tasks.failed.${req.type}`, { name: title }), errorMessage(e));
    return null;
  }
}

export async function cancelTask(id: string) {
  try {
    apply(await taskService.cancelTask(id));
  } catch {
    void poll();
  }
}

/**
 * After sign-in: shows the host's tasks, running and finished (they stay until cleared or the
 * host stops), and this browser's finished uploads and downloads from the same host run.
 */
export async function restoreTasks() {
  const mine = ++session;
  const user = useAuth.getState().user;
  if (user) storageService.getServerInfo().then((info) => mine === session && restoreBrowserTransfers(info.startedAt, String(user.id)), () => {});
  try {
    const list = await taskService.getTasks();
    if (mine !== session) return;
    for (const s of list) {
      tracked.set(s.id, { task: s, title: t(`tasks.title.${s.type}`, { name: s.name }) });
      apply(s);
    }
    schedule();
  } catch {
    /* older host without tasks */
  }
}

export function forgetTasks() {
  session++;
  window.clearTimeout(timer);
  tracked.clear();
  forgetBrowserTransfers();
  const ui = useUi.getState();
  ui.set({ transfers: ui.transfers.filter((x) => x.kind === 'scan') });
}

/** Clears selections: the items are being changed in the background. */
export const clearSelections = () => (['main', 'dropzone'] as const).forEach((p) => useBrowser.getState().clearSelection(p));

setTaskControl((id) => void cancelTask(id));
// Clear removes finished host tasks from the host as well, so they don't return after a reload.
setClearHandler((removed) => {
  for (const x of removed) {
    if (x.kind !== 'task' || !x.taskId) continue;
    tracked.delete(x.taskId);
    taskService.deleteTask(x.taskId).catch(() => {});
  }
});

/**
 * Uploads and downloads run in this page, so a reload or closing the tab stops them (host tasks and
 * scans keep running and come back). The browser asks before leaving while one is in progress;
 * browsers show their own wording for this prompt.
 */
window.addEventListener('beforeunload', (e) => {
  if (!useUi.getState().transfers.some((x) => (x.kind === 'upload' || x.kind === 'download') && x.status === 'running')) return;
  e.preventDefault();
  e.returnValue = '';
});
