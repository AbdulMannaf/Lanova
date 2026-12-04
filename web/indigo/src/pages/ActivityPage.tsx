import { useState } from 'react';
import { History, MonitorSmartphone, Undo2 } from 'lucide-react';
import { activityService } from '../services';
import { emitChange } from '../services/events';
import { ServiceError, errorMessage } from '../services/errors';
import type { UserActivity } from '../services/types';
import type { FileItem } from '../types';
import { useServiceQuery } from '../hooks/useServiceQuery';
import { Button, Card, EmptyState, ErrorState, LoadingState, PageHeader } from '../components/common/ui';
import { FileIcon } from '../components/files/FileIcon';
import { toast } from '../stores/toastStore';
import { formatDate, relativeTime } from '../utils/format';
import { useT } from '../i18n';

const REASONS = ['irreversible', 'already_undone', 'changed', 'missing', 'not_owner', 'forbidden'];

/** Minimal FileItem shape so FileIcon can pick the icon from the name. */
const iconItem = (a: UserActivity) => {
  const dot = a.itemName.lastIndexOf('.');
  return { type: a.itemType, name: a.itemName, extension: a.itemType === 'file' && dot > 0 ? a.itemName.slice(dot + 1).toLowerCase() : undefined } as FileItem;
};

export default function ActivityPage() {
  const { t } = useT();
  const q = useServiceQuery(() => activityService.getMyActivity(100), [], ['activity', 'files']);
  const [busy, setBusy] = useState<string | null>(null);
  const list = [...(q.data ?? [])].sort((a, b) => b.timestamp.localeCompare(a.timestamp));

  const reasonText = (a: UserActivity) => t(`activity.undo.reason.${a.undo.reason && REASONS.includes(a.undo.reason) ? a.undo.reason : 'unknown'}`);

  const detailText = (a: UserActivity): string | undefined => {
    const d = a.details;
    if (!d) return undefined;
    if (typeof d === 'string') return d;
    if (d.from && d.to) return t('activity.fromTo', { from: d.from, to: d.to });
    return d.to ?? d.from;
  };

  const undo = async (a: UserActivity) => {
    const action = t(`activity.type.${a.type}`);
    setBusy(a.id);
    try {
      await activityService.undoActivity(a.id);
      toast.success(t('activity.undo.success'), t('activity.undo.successDescription', { action, name: a.itemName }));
      emitChange('files', 'activity');
    } catch (e) {
      const code = e instanceof ServiceError ? e.apiCode : undefined;
      const msg = code === 'undo_unavailable' ? t('activity.undo.unavailable') : code === 'undo_conflict' ? t('activity.undo.conflict') : errorMessage(e);
      toast.error(t('activity.undo.failed'), msg);
      q.refetch();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="pb-8">
      <PageHeader icon={<History className="size-4" />} title={t('activity.title')} description={q.data ? `${t('activity.description')} · ${t('activity.count', { count: list.length })}` : t('activity.description')} />
      <div className="mx-auto max-w-4xl p-3 sm:p-4 md:p-6">
        {q.initialLoading ? (
          <LoadingState />
        ) : q.error && !q.data ? (
          <ErrorState message={q.error} onRetry={q.refetch} />
        ) : list.length === 0 ? (
          <EmptyState icon={<History className="size-5" />} title={t('activity.empty')} description={t('activity.emptyDescription')} />
        ) : (
          <Card>
            <ul className="divide-y divide-line">
              {list.map((a) => {
                const action = t(`activity.type.${a.type}`);
                const tip = a.undo.available ? undefined : reasonText(a);
                return (
                  <li key={a.id} className="flex items-center gap-3 px-3 py-2.5 sm:px-4">
                    <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-line bg-surface-2">
                      <FileIcon item={iconItem(a)} className="size-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px]">
                        <span className="text-muted">{action}</span> <span className="font-medium" title={a.itemName}>{a.itemName}</span>
                      </p>
                      <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-[12px] text-faint">
                        <span className="max-w-full truncate" title={`${t('activity.location')}: ${a.location}`}>{a.location}</span>
                        <span aria-hidden>·</span>
                        <time dateTime={a.timestamp} title={formatDate(a.timestamp, true)}>{relativeTime(a.timestamp)}</time>
                        <span aria-hidden>·</span>
                        <span className="inline-flex min-w-0 items-center gap-1" title={`${t('activity.device')}: ${a.device}`}>
                          <MonitorSmartphone className="size-3 shrink-0" />
                          <span className="truncate">{a.device}</span>
                        </span>
                      </p>
                      {detailText(a) && <p className="truncate text-[12px] text-faint" title={detailText(a)}>{detailText(a)}</p>}
                    </div>
                    <span title={tip} className="shrink-0">
                      <Button
                        size="sm"
                        icon={<Undo2 className="size-3.5" />}
                        disabled={!a.undo.available || busy !== null}
                        loading={busy === a.id}
                        aria-label={tip ? `${t('activity.undo.aria', { action, name: a.itemName })}. ${tip}` : t('activity.undo.aria', { action, name: a.itemName })}
                        onClick={() => undo(a)}
                      >
                        <span className="max-sm:sr-only">{t('activity.undo.button')}</span>
                      </Button>
                    </span>
                  </li>
                );
              })}
            </ul>
          </Card>
        )}
      </div>
    </div>
  );
}
