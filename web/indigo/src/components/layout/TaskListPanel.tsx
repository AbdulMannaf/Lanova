import { useMemo, useState } from 'react';
import { openScan } from '../../stores/duplicateStore';
import { ArrowDownToLine, ArrowDownWideNarrow, ArrowUpFromLine, ChevronRight, Copy, CopyCheck, FileArchive, FolderInput, FolderX, Images, PackageOpen, Trash2, ListTodo, Pause, Play, Trash, X, Power } from 'lucide-react';
import { useUi, type Transfer } from '../../stores/uiStore';
import { Modal } from '../common/Modal';
import { Badge, Button, EmptyState, IconButton, Progress } from '../common/ui';
import { formatBytes } from '../../utils/files';
import { cn, formatDate } from '../../utils/format';
import { useServerInfo } from '../../hooks/useAppData';
import { cancelShutdown, scheduleShutdown, useShutdown } from '../../stores/shutdownStore';
import { dialogs } from '../../stores/dialogStore';
import { t as tr0, useT } from '../../i18n';

type Filter = 'all' | 'active' | 'done';

export const isActive = (t: Transfer) => t.status === 'running' || t.status === 'paused';

/** Progress in percent; a finalizing upload shows how much is already in place on the host. */
export const taskPercent = (t: Transfer) => {
  if (!t.phase) return (t.loaded / Math.max(1, t.total)) * 100;
  // Uploads: one overall figure for storing and placing the files, so it only reaches 100% when all are in place.
  if (t.status === 'done') return 100;
  return ((t.loaded + (t.finalized ?? 0)) / Math.max(1, 2 * t.total)) * 100;
};

export function TaskStatus({ t }: { t: Transfer }) {
  const { t: tr } = useT();
  const pct = taskPercent(t);
  if (t.status === 'done') return <span className="text-success">{tr('layout.tasks.status.done')}</span>;
  if (t.status === 'cancelled') return <span className="text-faint">{tr('layout.tasks.status.cancelled')}</span>;
  if (t.status === 'error') return <span className="text-danger">{tr('layout.tasks.status.failed')}</span>;
  if (t.status === 'paused') return <span className="text-warning tabular-nums">{tr('layout.tasks.status.paused', { pct: pct.toFixed(0) })}</span>;
  if (t.phase) return <span className="text-muted tabular-nums">{tr(`layout.tasks.status.${t.phase}`, { pct: pct.toFixed(0) })}</span>;
  return <span className="text-muted tabular-nums">{tr('layout.tasks.status.percent', { pct: pct.toFixed(0) })}</span>;
}

export function TaskKindIcon({ t, className }: { t: Transfer; className?: string }) {
  if (t.kind === 'scan') {
    const I = { exact: CopyCheck, visual: Images, empty: FolderX, large: ArrowDownWideNarrow }[t.scanMode ?? 'exact'];
    return <I className={cn('size-3.5 shrink-0 text-accent', className)} />;
  }
  if (t.kind === 'task') {
    const I = { move: FolderInput, copy: Copy, trash: Trash, delete: X, emptyTrash: Trash2, extract: PackageOpen, compress: FileArchive }[t.taskType ?? 'move'];
    return <I className={cn('size-3.5 shrink-0', t.taskType === 'delete' || t.taskType === 'emptyTrash' ? 'text-danger' : 'text-accent', className)} />;
  }
  return t.kind === 'upload' ? <ArrowUpFromLine className={cn('size-3.5 shrink-0 text-accent', className)} /> : <ArrowDownToLine className={cn('size-3.5 shrink-0 text-success', className)} />;
}

/** Badge text: the operation for host tasks (Move, Extract…), otherwise the kind. */
export const taskBadge = (t: Transfer) =>
  t.kind === 'task' && t.taskType ? tr0(`layout.tasks.type.${t.taskType}`) : t.kind === 'scan' && t.scanMode ? tr0(`layout.tasks.scanType.${t.scanMode}`) : tr0(`layout.tasks.kind.${t.kind}`);

/** What a task is, for grouping in the floating panel: the scan mode, host operation or transfer direction. */
export const taskCategory = (t: Transfer) => (t.kind === 'scan' ? (t.scanMode ?? 'exact') : t.kind === 'task' ? (t.taskType ?? 'move') : t.kind);

/** Where a task reads from and writes to; folded away until asked for. */
function TaskInfoList({ t }: { t: Transfer }) {
  const { t: tr } = useT();
  if (!t.info?.length) return null;
  return (
    <dl className="mt-1.5 grid gap-1.5 rounded-md border border-line bg-surface-2 px-2.5 py-2 text-[11.5px]">
      {t.info.map((i) => (
        <div key={i.label} className="min-w-0">
          <dt className="text-faint">{tr(`layout.tasks.info.${i.label}`)}</dt>
          <dd className="max-h-32 overflow-y-auto">
            {i.values.map((v, n) => (
              <p key={n} className="font-mono text-[11px] break-words text-fg [overflow-wrap:anywhere]">{v}</p>
            ))}
            {!!i.more && <p className="text-faint">{tr('layout.tasks.info.more', { count: i.more })}</p>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Host tasks can only be cancelled. */
export const canPause = (t: Transfer) => t.kind !== 'task' && t.pausable !== false;

/** Second line of a task: bytes of a transfer, or what a scan is doing. */
export const taskDetail = (t: Transfer) => {
  if (t.detail) return t.detail;
  const bytes = tr0('layout.tasks.progress', { loaded: formatBytes(t.loaded), total: formatBytes(t.total) });
  // Uploads show only how many items are on the host.
  return t.fileCount ? tr0('layout.tasks.filesOnHost', { done: t.filesDone ?? 0, count: t.fileCount }) : bytes;
};

/** Opens the result of a finished duplicate scan. */
export function ReviewScan({ t }: { t: Transfer }) {
  const { t: tr } = useT();
  const set = useUi((s) => s.set);
  if (t.kind !== 'scan' || t.status !== 'done') return null;
  return (
    <Button size="sm" variant="ghost" onClick={() => (set({ tasksOpen: false }), openScan(t.scanId!))}>
      {tr('duplicates.review')}
    </Button>
  );
}

/** Admins (when the host allows it): shut the host down once every pending task is done. */
function ShutdownControl() {
  const { t: tr } = useT();
  const info = useServerInfo().data?.shutdown;
  const waitingLocal = useShutdown((s) => s.waitingLocal);
  if (!info || (!info.available && !info.pending)) return null;
  const pending = info.pending;
  const busy = waitingLocal || !!pending;
  return (
    <div className={cn('mb-3 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-[12.5px]', busy ? 'border-warning/40 bg-[color-mix(in_srgb,var(--c-warning)_8%,transparent)]' : 'border-line')}>
      <Power className={cn('size-4 shrink-0', busy ? 'text-warning' : 'text-muted')} />
      <p className="min-w-0 flex-1 basis-48 break-words">
        {pending?.startsAt
          ? tr('layout.shutdown.countdown', { time: formatDate(pending.startsAt, true) })
          : pending
            ? tr('layout.shutdown.waitingHost', { name: pending.requestedBy })
            : waitingLocal
              ? tr('layout.shutdown.waitingLocal')
              : tr('layout.shutdown.hint')}
      </p>
      {busy ? (
        <Button size="sm" variant="outline" className="ml-auto shrink-0" icon={<X className="size-3.5" />} onClick={() => void cancelShutdown(!!pending)}>
          {tr('layout.shutdown.cancel')}
        </Button>
      ) : (
        <Button
          size="sm"
          variant="outline"
          icon={<Power className="size-3.5" />}
          className="ml-auto shrink-0 text-danger"
          onClick={async () => {
            if (await dialogs.confirm({ title: tr0('layout.shutdown.confirmTitle'), message: tr0('layout.shutdown.confirmMessage'), confirmLabel: tr0('layout.shutdown.schedule'), danger: true })) scheduleShutdown();
          }}
        >
          {tr('layout.shutdown.schedule')}
        </Button>
      )}
    </div>
  );
}

/** Full task list: per-task, selected-task and bulk Pause / Resume / Cancel. */
export function TaskListPanel() {
  const { t: tr } = useT();
  const open = useUi((s) => s.tasksOpen);
  const transfers = useUi((s) => s.transfers);
  const control = useUi((s) => s.controlTransfers);
  const clear = useUi((s) => s.clearTransfers);
  const set = useUi((s) => s.set);
  const [filter, setFilter] = useState<Filter>('all');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [openInfo, setOpenInfo] = useState<Set<string>>(new Set());
  const toggleInfo = (id: string) =>
    setOpenInfo((s) => {
      const n = new Set(s);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });

  const shown = useMemo(() => transfers.filter((t) => (filter === 'all' ? true : filter === 'active' ? isActive(t) : !isActive(t))), [transfers, filter]);
  if (!open) return null;

  const selected = transfers.filter((t) => sel.has(t.id));
  const ids = (list: Transfer[]) => list.map((t) => t.id);
  const running = transfers.filter((t) => t.status === 'running');
  const paused = transfers.filter((t) => t.status === 'paused');
  const active = transfers.filter(isActive);
  const allShownSelected = shown.length > 0 && shown.every((t) => sel.has(t.id));
  const toggle = (id: string) =>
    setSel((s) => {
      const n = new Set(s);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });
  const close = () => {
    setSel(new Set());
    set({ tasksOpen: false });
  };

  const counts: Record<Filter, number> = { all: transfers.length, active: active.length, done: transfers.length - active.length };

  return (
    <Modal
      icon={<ListTodo className="size-4" />}
      title={tr('layout.tasks.title')}
      description={active.length ? tr('layout.tasks.summary', { running: running.length, paused: paused.length }) : tr('layout.tasks.noActive')}
      onClose={close}
      size="lg"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" icon={<Pause className="size-3.5" />} disabled={!running.length} onClick={() => control(ids(running), 'pause')}>
              {tr('layout.tasks.pauseAll')}
            </Button>
            <Button size="sm" icon={<Play className="size-3.5" />} disabled={!paused.length} onClick={() => control(ids(paused), 'resume')}>
              {tr('layout.tasks.resumeAll')}
            </Button>
            <Button size="sm" variant="outline" icon={<X className="size-3.5" />} disabled={!active.length} onClick={() => control(ids(active), 'cancel')} className="text-danger">
              {tr('layout.tasks.cancelAll')}
            </Button>
          </div>
          <Button size="sm" variant="ghost" icon={<Trash className="size-3.5" />} disabled={counts.done === 0} onClick={clear}>
            {tr('layout.tasks.clearFinished')}
          </Button>
        </div>
      }
    >
      <ShutdownControl />
      <div className="-mx-1 mb-3 flex flex-wrap items-center gap-2">
        <div className="flex rounded-md border border-line p-0.5" role="tablist" aria-label={tr('layout.tasks.filterLabel')}>
          {(['all', 'active', 'done'] as const).map((f) => (
            <button key={f} role="tab" aria-selected={filter === f} onClick={() => setFilter(f)} className={cn('rounded px-2.5 py-1 text-[12.5px] font-medium', filter === f ? 'bg-accent-soft text-accent' : 'text-muted hover:text-fg')}>
              {tr(`layout.tasks.filter.${f}`)} <span className="text-faint tabular-nums">{counts[f]}</span>
            </button>
          ))}
        </div>
        {selected.length > 0 && (
          <div className="ml-auto flex flex-wrap items-center gap-1 animate-fade">
            <span className="mr-1 text-[12.5px] font-medium">{tr('layout.tasks.selected', { count: selected.length })}</span>
            <Button size="sm" variant="ghost" icon={<Pause className="size-3.5" />} disabled={!selected.some((t) => t.status === 'running')} onClick={() => control(ids(selected), 'pause')}>
              {tr('layout.tasks.pause')}
            </Button>
            <Button size="sm" variant="ghost" icon={<Play className="size-3.5" />} disabled={!selected.some((t) => t.status === 'paused')} onClick={() => control(ids(selected), 'resume')}>
              {tr('layout.tasks.resume')}
            </Button>
            <Button size="sm" variant="ghost" icon={<X className="size-3.5" />} disabled={!selected.some(isActive)} onClick={() => control(ids(selected), 'cancel')} className="text-danger hover:text-danger">
              {tr('layout.tasks.cancel')}
            </Button>
          </div>
        )}
      </div>

      {!shown.length ? (
        <EmptyState icon={<ListTodo className="size-5" />} title={transfers.length ? tr('layout.tasks.noMatch') : tr('layout.tasks.noTasks')} description={tr('layout.tasks.emptyHint')} />
      ) : (
        <div className="-mx-1 overflow-hidden rounded-lg border border-line">
          <label className="flex items-center gap-2.5 border-b border-line bg-surface-2 px-3 py-2 text-[11.5px] text-faint">
            <input
              type="checkbox"
              aria-label={tr('layout.tasks.selectAllShown')}
              checked={allShownSelected}
              onChange={(e) => setSel(e.target.checked ? new Set([...sel, ...ids(shown)]) : new Set([...sel].filter((id) => !shown.some((t) => t.id === id))))}
              className="accent-[var(--c-accent)]"
            />
            {tr('layout.tasks.selectAll')}
          </label>
          <ul className="max-h-[min(52vh,420px)] divide-y divide-line overflow-auto">
            {shown.map((t) => {
              const pct = taskPercent(t);
              return (
                <li key={t.id} className={cn('flex items-center gap-2.5 px-3 py-2.5', sel.has(t.id) && 'bg-accent-soft')}>
                  <input type="checkbox" aria-label={tr('layout.tasks.selectItem', { name: t.name })} checked={sel.has(t.id)} onChange={() => toggle(t.id)} className="shrink-0 accent-[var(--c-accent)]" />
                  <TaskKindIcon t={t} />
                  <div className="min-w-0 flex-1">
                    <div className="flex justify-between gap-2 text-[12.5px]">
                      <span className="truncate font-medium" title={t.name}>{t.name}</span>
                      <span className="shrink-0 text-[12px]"><TaskStatus t={t} /></span>
                    </div>
                    <Progress value={pct} className="mt-1 h-1" tone={t.status === 'paused' ? 'warning' : 'accent'} />
                    <div className="mt-0.5 flex items-center gap-2 text-[11px] text-faint tabular-nums">
                      <span className="min-w-0 truncate">{taskDetail(t)}</span>
                      <Badge className="py-0">{taskBadge(t)}</Badge>
                      {!!t.info?.length && (
                        <button type="button" aria-expanded={openInfo.has(t.id)} onClick={() => toggleInfo(t.id)} className="ml-auto flex shrink-0 items-center gap-0.5 rounded px-1 text-muted hover:text-accent">
                          <ChevronRight className={cn('size-3 transition-transform', openInfo.has(t.id) && 'rotate-90')} />
                          {tr(openInfo.has(t.id) ? 'layout.tasks.info.hide' : 'layout.tasks.info.show')}
                        </button>
                      )}
                    </div>
                    {openInfo.has(t.id) && <TaskInfoList t={t} />}
                  </div>
                  <div className="flex shrink-0 items-center">
                    <ReviewScan t={t} />
                    {t.status === 'running' && canPause(t) && (
                      <IconButton size="sm" label={tr('layout.tasks.pause')} onClick={() => control([t.id], 'pause')}>
                        <Pause className="size-3.5" />
                      </IconButton>
                    )}
                    {t.status === 'paused' && (
                      <IconButton size="sm" label={tr('layout.tasks.resume')} onClick={() => control([t.id], 'resume')}>
                        <Play className="size-3.5" />
                      </IconButton>
                    )}
                    {isActive(t) && (
                      <IconButton size="sm" label={tr('layout.tasks.cancel')} onClick={() => control([t.id], 'cancel')} className="hover:text-danger">
                        <X className="size-3.5" />
                      </IconButton>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Modal>
  );
}
