import { useState } from 'react';
import { ChevronDown, ChevronUp, ListTodo, Pause, Play, X } from 'lucide-react';
import { ReviewScan, canPause, TaskKindIcon, TaskStatus, isActive, taskDetail } from './TaskListPanel';
import { useUi } from '../../stores/uiStore';
import { IconButton, Progress } from '../common/ui';
import { USE_MOCK_API } from '../../services';
import { useT } from '../../i18n';

/** Floating list of simulated uploads/downloads with progress. */
export function TransfersPanel() {
  const { t: tr } = useT();
  const transfers = useUi((s) => s.transfers);
  const control = useUi((s) => s.controlTransfers);
  const tasksOpen = useUi((s) => s.tasksOpen);
  const setUi = useUi((s) => s.set);
  const clear = useUi((s) => s.clearTransfers);
  const [min, setMin] = useState(false);
  if (!transfers.length || tasksOpen) return null;
  const active = transfers.filter(isActive);
  const running = active.length;
  const scans = active.filter((x) => x.kind === 'scan').length;
  const hostTasks = active.filter((x) => x.kind === 'task').length;
  // "1 duplicate scan running", "2 transfers in progress" or "3 tasks in progress".
  const title = !running
    ? transfers.every((x) => x.kind === 'scan') ? tr('layout.transfers.scansComplete') : transfers.some((x) => x.kind === 'scan' || x.kind === 'task') ? tr('layout.transfers.tasksComplete') : tr('layout.transfers.complete')
    : scans === running ? tr('layout.transfers.scansRunning', { count: running }) : scans || hostTasks ? tr('layout.transfers.tasksRunning', { count: running }) : tr('layout.transfers.inProgress', { count: running });

  return (
    <div className="fixed bottom-3 left-3 z-[65] w-[300px] max-w-[calc(100vw-24px)] overflow-hidden rounded-lg border border-line bg-elevated shadow-xl shadow-black/20 animate-slide-up">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <p className="flex-1 text-[12.5px] font-medium">
          {title} {USE_MOCK_API && <span className="font-normal text-faint">{tr('layout.transfers.simulated')}</span>}
        </p>
        <IconButton size="sm" label={tr('layout.transfers.openTaskList')} onClick={() => setUi({ tasksOpen: true })} className="size-6">
          <ListTodo className="size-3.5" />
        </IconButton>
        <IconButton size="sm" label={min ? tr('layout.transfers.expand') : tr('layout.transfers.minimize')} onClick={() => setMin(!min)} className="size-6">
          {min ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
        </IconButton>
        {!running && (
          <IconButton size="sm" label={tr('layout.transfers.clear')} onClick={clear} className="size-6">
            <X className="size-3.5" />
          </IconButton>
        )}
      </div>
      {!min && (
        <ul className="max-h-60 overflow-auto p-1.5">
          {transfers.map((t) => {
            const pct = (t.loaded / Math.max(1, t.total)) * 100;
            return (
              <li key={t.id} className="flex items-center gap-2.5 rounded-md px-1.5 py-1.5">
                <TaskKindIcon t={t} />
                <div className="min-w-0 flex-1">
                  <div className="flex justify-between gap-2 text-[12px]">
                    <span className="truncate">{t.name}</span>
                    <span className="shrink-0"><TaskStatus t={t} /></span>
                  </div>
                  <Progress value={pct} className="mt-1 h-1" />
                  <p className="mt-0.5 text-[10.5px] text-faint tabular-nums">
                    {taskDetail(t)}
                  </p>
                </div>
                <ReviewScan t={t} />
                {t.status === 'running' && canPause(t) && (
                  <IconButton size="sm" label={tr('layout.tasks.pause')} className="size-6" onClick={() => control([t.id], 'pause')}>
                    <Pause className="size-3.5" />
                  </IconButton>
                )}
                {t.status === 'paused' && (
                  <IconButton size="sm" label={tr('layout.tasks.resume')} className="size-6" onClick={() => control([t.id], 'resume')}>
                    <Play className="size-3.5" />
                  </IconButton>
                )}
                {isActive(t) && (
                  <IconButton size="sm" label={tr('layout.tasks.cancel')} className="size-6" onClick={() => control([t.id], 'cancel')}>
                    <X className="size-3.5" />
                  </IconButton>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
