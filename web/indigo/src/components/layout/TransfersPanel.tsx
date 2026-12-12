import { useState } from 'react';
import { ChevronDown, ChevronUp, ListTodo, Pause, Play, X } from 'lucide-react';
import { canPause, taskCategory, TaskKindIcon, TaskStatus, isActive, taskDetail, taskPercent } from './TaskListPanel';
import { useUi } from '../../stores/uiStore';
import { IconButton, Progress } from '../common/ui';
import { USE_MOCK_API } from '../../services';
import { useT } from '../../i18n';

/** Floating list of the tasks still running or paused, with progress. */
export function TransfersPanel() {
  const { t: tr } = useT();
  const transfers = useUi((s) => s.transfers);
  const control = useUi((s) => s.controlTransfers);
  const tasksOpen = useUi((s) => s.tasksOpen);
  const setUi = useUi((s) => s.set);
  const [min, setMin] = useState(false);
  // Only tasks still running or paused; finished ones stay in the task list.
  const active = transfers.filter(isActive);
  if (!active.length || tasksOpen) return null;
  const running = active.length;
  // Named after what runs ("2 large file scans running", "1 upload in progress"), or "3 tasks in progress" when mixed.
  const kinds = new Set(active.map(taskCategory));
  const title = kinds.size === 1 ? tr(`layout.transfers.running.${[...kinds][0]}`, { count: running }) : tr('layout.transfers.tasksRunning', { count: running });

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
      </div>
      {!min && (
        <ul className="max-h-60 overflow-auto p-1.5">
          {active.map((t) => {
            const pct = taskPercent(t);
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
