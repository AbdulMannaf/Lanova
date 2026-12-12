/**
 * Duplicate scans run on the host (docs/API.md "Duplicate scans"). This store starts them, polls
 * the active ones and mirrors each scan into the shared task list (uiStore.transfers), where it
 * can be paused, resumed and cancelled like any other task.
 */
import { create } from 'zustand';
import { duplicateService } from '../services';
import { ServiceError, errorMessage } from '../services/errors';
import { formatBytes } from '../utils/files';
import type { DuplicateMode, DuplicateScan, EmptyKind } from '../types';
import { goTo } from '../utils/navigation';
import { toast } from './toastStore';
import { setScanControl, useUi, type TaskInfo, type Transfer } from './uiStore';
import { resolveInfo } from './taskInfo';
import { t } from '../i18n';

interface DuplicateStore {
  scans: DuplicateScan[];
  loaded: boolean;
}

export const useDuplicates = create<DuplicateStore>(() => ({ scans: [], loaded: false }));

export const isScanActive = (s: DuplicateScan) => s.status === 'queued' || s.status === 'running' || s.status === 'paused';
/** "Pictures", "Pictures, Music" or "Pictures and 3 more"; "All locations" for everything. */
export function scanFolderName(s: DuplicateScan): string {
  const names = (s.folderNames?.length ? s.folderNames : [s.folderName]).filter(Boolean);
  if (!names.length) return t('duplicates.allLocations');
  return names.length <= 2 ? names.join(', ') : t('duplicates.andMore', { name: names[0], count: names.length - 1 });
}
/** Opens a scan's results on its page: Empty files and folders, or Duplicate files. */
export const openScan = (id: string) => {
  const s = useDuplicates.getState().scans.find((x) => x.id === id);
  goTo(`/${s?.mode === 'empty' ? 'empty' : s?.mode === 'large' ? 'large' : 'duplicates'}?scan=${encodeURIComponent(id)}`, true);
};

const taskId = (id: string) => `scan:${id}`;

/** Listing has no known total and is quick; the rest of the bar follows the current phase. */
function progress(s: DuplicateScan): number {
  if (s.status === 'done') return 100;
  if (s.phase === 'listing') return 0;
  const part = s.total ? s.processed / s.total : 1;
  return s.phase === 'hashing' ? 5 + part * (s.mode === 'visual' ? 80 : 94) : 85 + part * 14;
}

function toTask(s: DuplicateScan): Transfer {
  const status = s.status === 'queued' ? 'running' : s.status;
  return { id: taskId(s.id), kind: 'scan', scanId: s.id, scanMode: s.mode, info: scanInfo(s), name: t(`duplicates.task.${s.mode}`, { name: scanFolderName(s) }), detail: scanDetail(s), total: 100, loaded: progress(s), status, startedAt: Date.parse(s.startedAt), error: s.error ?? undefined };
}

/** Details for the task list: the folders scanned and, per mode, what is looked for. */
function scanInfo(s: DuplicateScan): TaskInfo[] {
  const names = (s.folderNames?.length ? s.folderNames : [s.folderName]).filter(Boolean);
  const info: TaskInfo[] = [{ label: 'folders', values: names.length ? names : [t('duplicates.allLocations')] }];
  if (s.mode === 'large' && s.minSize) info.push({ label: 'minSize', values: [formatBytes(s.minSize)] });
  if (s.mode === 'empty' && s.empty?.length) info.push({ label: 'lookFor', values: s.empty.map((k) => t(`layout.tasks.info.empty.${k}`)) });
  return info;
}

export function scanDetail(s: DuplicateScan): string {
  if (s.status === 'queued') return t('duplicates.state.queued');
  if (s.status === 'cancelled') return t('duplicates.state.cancelled');
  if (s.status === 'error') return s.error ?? t('duplicates.state.error');
  if (s.status === 'done' && s.mode === 'large') return s.duplicateCount ? t('duplicates.state.largeDone', { count: s.duplicateCount, size: formatBytes(s.reclaimableBytes) }) : t('duplicates.state.largeNone');
  if (s.status === 'done' && s.mode === 'empty') return s.duplicateCount ? t('duplicates.state.emptyDone', { count: s.duplicateCount }) : t('duplicates.state.emptyNone');
  if (s.status === 'done') return s.groupCount ? t('duplicates.state.done', { count: s.groupCount }) : t('duplicates.state.none');
  if (s.phase === 'listing') return t('duplicates.state.listing', { count: s.filesFound });
  return t(`duplicates.state.${s.phase}`, { processed: s.processed, total: s.total });
}

function apply(next: DuplicateScan) {
  const prev = useDuplicates.getState().scans.find((x) => x.id === next.id);
  useDuplicates.setState((st) => ({ scans: prev ? st.scans.map((x) => (x.id === next.id ? next : x)) : [next, ...st.scans] }));
  useUi.getState().upsertTransfer(toTask(next));
  if (!prev || !isScanActive(prev) || isScanActive(next)) return;
  if (next.status === 'done') {
    const review = { label: t('duplicates.review'), onClick: () => openScan(next.id) };
    if (next.groupCount) toast.success(t('duplicates.finished', { name: scanFolderName(next) }), scanDetail(next), review);
    else toast.info(t('duplicates.finished', { name: scanFolderName(next) }), scanDetail(next));
  } else if (next.status === 'error') toast.error(t('duplicates.failed'), scanDetail(next));
}

let timer = 0;
let session = 0;

function schedule() {
  window.clearTimeout(timer);
  if (useDuplicates.getState().scans.some(isScanActive)) timer = window.setTimeout(() => void poll(), 1000);
}

async function poll() {
  const mine = session;
  try {
    const scans = await duplicateService.getScans();
    if (mine !== session) return;
    const known = useDuplicates.getState().scans;
    scans.filter((s) => known.some((k) => k.id === s.id && isScanActive(k)) || isScanActive(s)).forEach(apply);
    // A host that restarted has forgotten its scans.
    for (const k of known.filter((k) => isScanActive(k) && !scans.some((s) => s.id === k.id))) apply({ ...k, status: 'error', error: t('duplicates.lost') });
  } catch {
    /* offline: keep the last state and try again */
  }
  if (mine === session) schedule();
}

/** After sign-in: shows scans that are still running or finished while the page was closed. */
export async function restoreScans() {
  const mine = ++session;
  try {
    const scans = await duplicateService.getScans();
    if (mine !== session) return;
    useDuplicates.setState({ scans, loaded: true });
    scans.filter(isScanActive).forEach((s) => useUi.getState().upsertTransfer(toTask(s)));
    schedule();
  } catch {
    // No permission, or an older host without duplicate scans.
    if (mine === session) useDuplicates.setState({ scans: [], loaded: true });
  }
}

/** Sign-out: forget everything of the previous user (their scans go on in the host). */
export function forgetScans() {
  session++;
  window.clearTimeout(timer);
  useDuplicates.setState({ scans: [], loaded: false });
  const ui = useUi.getState();
  ui.set({ transfers: ui.transfers.filter((x) => x.kind !== 'scan') });
}

export async function startScan(folderIds: string[] | null, mode: DuplicateMode, empty?: EmptyKind[], minSize?: number) {
  try {
    const s = await duplicateService.startScan(folderIds, mode, empty, minSize);
    apply(s);
    // The scanned folders as host paths; every location stays as it is.
    const ids = (folderIds ?? []).filter((x) => x && x !== 'root');
    if (ids.length) {
      const base = scanInfo(s);
      void resolveInfo([{ label: 'folders', refs: ids.map((id, i) => ({ id, name: s.folderNames?.[i] ?? '' })) }]).then(([folders]) => useUi.getState().setTransferInfo(taskId(s.id), [folders, ...base.slice(1)]));
    }
    toast.info(t('duplicates.started', { name: scanFolderName(s) }), t('duplicates.startedHint'), { label: t('duplicates.showTasks'), onClick: () => useUi.getState().set({ tasksOpen: true }) });
    schedule();
  } catch (e) {
    toast.error(t('duplicates.startFailed'), errorMessage(e));
  }
}

export async function controlScan(id: string, action: 'pause' | 'resume' | 'cancel') {
  try {
    apply(await duplicateService.controlScan(id, action));
  } catch (e) {
    // 409: it finished in the meantime; the next poll shows the real state.
    if (!(e instanceof ServiceError && e.status === 409)) toast.error(t('duplicates.controlFailed'), errorMessage(e));
    void poll();
  }
  schedule();
}

export async function removeScan(id: string) {
  try {
    await duplicateService.deleteScan(id);
    useDuplicates.setState((s) => ({ scans: s.scans.filter((x) => x.id !== id) }));
    const ui = useUi.getState();
    ui.set({ transfers: ui.transfers.filter((x) => x.id !== taskId(id)) });
  } catch (e) {
    toast.error(t('duplicates.controlFailed'), errorMessage(e));
  }
}

setScanControl((id, action) => void controlScan(id, action));
