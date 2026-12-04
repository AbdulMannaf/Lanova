import { useMemo, useState } from 'react';
import { Copy, Link2Off, Share2, FolderOpen } from 'lucide-react';
import { useShares } from '../hooks/useAppData';
import { shareService } from '../services';
import { Badge, Button, Card, EmptyState, ErrorState, IconButton, LoadingState, PageHeader, Select } from '../components/common/ui';
import { FileIcon } from '../components/files/FileIcon';
import { dialogs } from '../stores/dialogStore';
import { toast } from '../stores/toastStore';
import { fileActions } from '../hooks/fileActions';
import type { Share, SharePermission } from '../types';
import { copyText, cn, formatDate } from '../utils/format';
import { errorMessage } from '../services/errors';
import { t as tr, useT } from '../i18n';

const STATUS_TONE = { active: 'success', expired: 'neutral', disabled: 'warning' } as const;
const PERMISSIONS: SharePermission[] = ['view', 'download', 'edit'];

export default function SharedPage() {
  const { t } = useT();
  const q = useShares();
  const [filter, setFilter] = useState<'all' | Share['status']>('all');
  const shares = useMemo(() => (q.data ?? []).filter((s) => filter === 'all' || s.status === filter), [q.data, filter]);

  const copy = async (s: Share) => {
    const link = shareService.getShareLink(s);
    (await copyText(link)) ? toast.success(tr('pages.shared.linkCopied'), link) : toast.error(tr('pages.common.copyFailed'));
  };
  const remove = async (s: Share) => {
    const ok = await dialogs.confirm({ title: tr('pages.shared.stopConfirm.title'), message: tr('pages.shared.stopConfirm.message', { name: s.item?.name ?? '' }), confirmLabel: tr('pages.shared.stopConfirm.confirm'), danger: true });
    if (!ok) return;
    try {
      await shareService.removeShare(s.id);
      toast.success(tr('pages.shared.removed'), s.item?.name);
    } catch (e) {
      toast.error(tr('pages.shared.removeFailed'), errorMessage(e));
    }
  };
  const update = async (s: Share, patch: Partial<Pick<Share, 'permission' | 'status'>>) => {
    try {
      await shareService.updateShare(s.id, patch);
      toast.success(tr('pages.shared.updated'));
    } catch (e) {
      toast.error(tr('pages.shared.updateFailed'), errorMessage(e));
    }
  };

  return (
    <div className="pb-8">
      <PageHeader
        icon={<Share2 className="size-4" />}
        title={t('pages.shared.title')}
        description={t('pages.shared.description')}
        actions={
          <Select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)} aria-label={t('pages.shared.filterByStatus')}>
            <option value="all">{t('pages.shared.allStatuses')}</option>
            <option value="active">{t('pages.shared.status.active')}</option>
            <option value="expired">{t('pages.shared.status.expired')}</option>
            <option value="disabled">{t('pages.shared.status.disabled')}</option>
          </Select>
        }
      />
      <div className="p-4 md:p-6">
        <Card className="overflow-hidden">
          {q.initialLoading ? (
            <LoadingState />
          ) : q.error ? (
            <ErrorState message={q.error} onRetry={q.refetch} />
          ) : !shares.length ? (
            <EmptyState icon={<Share2 className="size-5" />} title={t('pages.shared.emptyTitle')} description={t('pages.shared.emptyDescription')} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] text-[13px]">
                <thead>
                  <tr className="border-b border-line text-left text-[11.5px] text-faint">
                    <th className="px-4 py-2.5 font-medium">{t('pages.shared.col.item')}</th>
                    <th className="px-3 py-2.5 font-medium">{t('pages.common.status')}</th>
                    <th className="px-3 py-2.5 font-medium">{t('pages.common.access')}</th>
                    <th className="px-3 py-2.5 font-medium">{t('pages.shared.col.sharedWith')}</th>
                    <th className="px-3 py-2.5 font-medium">{t('pages.shared.col.created')}</th>
                    <th className="px-3 py-2.5 font-medium">{t('pages.shared.col.expires')}</th>
                    <th className="px-4 py-2.5 text-right font-medium">{t('pages.common.actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {shares.map((s) => (
                    <tr key={s.id} className="hover:bg-hover/60">
                      <td className="px-4 py-2.5">
                        <div className="flex min-w-0 items-center gap-2.5">
                          {s.item && <FileIcon item={s.item} className="size-[18px]" />}
                          <div className="min-w-0 leading-tight">
                            <p className="truncate font-medium">{s.item?.name}</p>
                            <p className="truncate text-[11.5px] text-faint">{s.item?.location}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge tone={STATUS_TONE[s.status]}>{t(`pages.shared.status.${s.status}`)}</Badge>
                      </td>
                      <td className="px-3 py-2.5">
                        <Select value={s.permission} onChange={(e) => update(s, { permission: e.target.value as SharePermission })} className="h-7 text-[12.5px]" aria-label={t('pages.shared.accessPermission')}>
                          {PERMISSIONS.map((k) => (
                            <option key={k} value={k}>{t(`pages.shared.permission.${k}`)}</option>
                          ))}
                        </Select>
                      </td>
                      <td className="px-3 py-2.5 text-muted">
                        {s.sharedWith}
                        <span className="block text-[11px] text-faint">{t('pages.shared.opens', { count: s.accessCount })}</span>
                      </td>
                      <td className="px-3 py-2.5 text-muted">{formatDate(s.createdAt)}</td>
                      <td className={cn('px-3 py-2.5', s.status === 'expired' ? 'text-danger' : 'text-muted')}>{s.expiresAt ? formatDate(s.expiresAt) : t('pages.common.never')}</td>
                      <td className="px-4 py-2.5">
                        <div className="flex items-center justify-end gap-1">
                          <Button size="sm" variant="outline" icon={<Copy className="size-3.5" />} disabled={s.status !== 'active'} onClick={() => copy(s)}>
                            {t('pages.shared.copyLink')}
                          </Button>
                          {s.status !== 'expired' && (
                            <Button size="sm" variant="ghost" onClick={() => update(s, { status: s.status === 'active' ? 'disabled' : 'active' })}>
                              {s.status === 'active' ? t('pages.shared.disable') : t('pages.shared.enable')}
                            </Button>
                          )}
                          {s.item && (
                            <IconButton size="sm" label={t('pages.shared.showInFolder')} onClick={() => fileActions.showInFolder(s.item!)}>
                              <FolderOpen className="size-4" />
                            </IconButton>
                          )}
                          <IconButton size="sm" label={t('pages.shared.removeSharing')} onClick={() => remove(s)} className="hover:text-danger">
                            <Link2Off className="size-4" />
                          </IconButton>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
