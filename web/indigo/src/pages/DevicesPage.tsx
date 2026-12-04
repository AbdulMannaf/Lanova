import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Ban, Eye, MonitorSmartphone, ShieldCheck, Unplug, X, ShieldOff, Info } from 'lucide-react';
import { useDevices, useServerInfo } from '../hooks/useAppData';
import { hostDeviceLabel } from '../utils/connection';
import { deviceService } from '../services';
import { Badge, Button, Card, EmptyState, ErrorState, IconButton, LoadingState, PageHeader, Select } from '../components/common/ui';
import { DeviceIcon, StatusDot } from '../components/common/DeviceIcon';
import { dialogs } from '../stores/dialogStore';
import { toast } from '../stores/toastStore';
import type { AccessLevel, Device, DeviceStatus } from '../types';
import { formatBytes } from '../utils/files';
import { cn, formatDate, formatDuration, relativeTime } from '../utils/format';
import { errorMessage } from '../services/errors';
import { t as tr, useT } from '../i18n';

const FILTERS: ('all' | DeviceStatus)[] = ['all', 'online', 'idle', 'offline', 'blocked'];

export function AccessBadge({ level }: { level: AccessLevel }) {
  const { t } = useT();
  if (level === 'read-write') return <Badge tone="success"><ShieldCheck className="size-3" /> {t('pages.devices.access.readWrite')}</Badge>;
  if (level === 'read-only') return <Badge tone="warning"><Eye className="size-3" /> {t('pages.devices.access.readOnly')}</Badge>;
  return <Badge tone="danger"><ShieldOff className="size-3" /> {t('pages.devices.access.none')}</Badge>;
}

async function act(fn: () => Promise<void>, ok: string) {
  try {
    await fn();
    toast.success(ok, tr('pages.common.updatedMockOnly'));
  } catch (e) {
    toast.error(tr('pages.common.actionFailed'), errorMessage(e));
  }
}

async function disconnect(d: Device) {
  if (await dialogs.confirm({ title: tr('pages.devices.disconnectConfirm.title', { name: d.name }), message: tr('pages.devices.disconnectConfirm.message'), confirmLabel: tr('pages.devices.disconnectConfirm.confirm') }))
    await act(() => deviceService.disconnectDevice(d.id), tr('pages.devices.disconnected', { name: d.name }));
}
async function block(d: Device) {
  if (await dialogs.confirm({ title: tr('pages.devices.blockConfirm.title', { name: d.name }), message: tr('pages.devices.blockConfirm.message', { ip: d.ipv4, mac: d.macAddress }), confirmLabel: tr('pages.devices.blockConfirm.confirm'), danger: true }))
    await act(() => deviceService.blockDevice(d.id), tr('pages.devices.blocked', { name: d.name }));
}

function DeviceDrawer({ device, onClose }: { device: Device; onClose: () => void }) {
  const { t } = useT();
  const locked = device.isCurrent || device.isHost;
  const serverInfo = useServerInfo().data;
  const rows: [string, React.ReactNode][] = [
    [t('pages.common.status'), <span className="flex items-center gap-1.5"><StatusDot status={device.status} />{t(`pages.devices.filter.${device.status}`)}</span>],
    [t('pages.devices.row.os'), device.os],
    [t('pages.devices.row.browser'), device.browser],
    [t('pages.devices.row.ipv4'), <code className="font-mono">{device.ipv4}</code>],
    [t('pages.devices.row.mac'), <code className="font-mono">{device.macAddress}</code>],
    [t('pages.devices.row.connectedSince'), formatDate(device.connectedAt, true)],
    [t('pages.devices.row.duration'), device.status === 'offline' || device.status === 'blocked' ? '—' : formatDuration(device.connectedAt)],
    [t('pages.devices.row.lastActivity'), t('pages.devices.row.lastActivityValue', { relative: relativeTime(device.lastActiveAt), date: formatDate(device.lastActiveAt, true) })],
    [t('pages.devices.row.transferred'), formatBytes(device.transferredBytes)],
    [t('pages.devices.row.accessLevel'), <AccessBadge level={device.accessLevel} />],
  ];
  return (
    <div className="fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-label={t('pages.devices.detailsLabel', { name: device.name })}>
      <div className="absolute inset-0 bg-black/40 animate-fade" onClick={onClose} />
      <aside className="absolute inset-y-0 right-0 flex w-full max-w-md flex-col border-l border-line bg-elevated shadow-2xl animate-slide-up" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <div className="flex items-center gap-3 border-b border-line p-4">
          <div className="flex size-10 items-center justify-center rounded-xl bg-surface-2 text-muted">
            <DeviceIcon kind={device.kind} className="size-5" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold">{device.name}</p>
            <p className="text-[12px] text-muted">{device.isHost ? hostDeviceLabel(serverInfo) : device.isCurrent ? t('pages.devices.thisDevice') : t('pages.devices.clientDevice')}</p>
          </div>
          <IconButton label={t('common.actions.close')} onClick={onClose} autoFocus>
            <X className="size-4" />
          </IconButton>
        </div>
        <dl className="grid flex-1 grid-cols-[140px_1fr] content-start gap-x-4 gap-y-3 overflow-auto p-4 text-[13px]">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted">{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
          <dt className="text-muted">{t('pages.devices.row.changeAccess')}</dt>
          <dd>
            <Select value={device.accessLevel} disabled={locked || device.status === 'blocked'} onChange={(e) => act(() => deviceService.setDeviceAccess(device.id, e.target.value as AccessLevel), tr('pages.devices.accessChanged'))} aria-label={t('pages.devices.row.accessLevel')}>
              <option value="read-write">{t('pages.devices.access.readWrite')}</option>
              <option value="read-only">{t('pages.devices.access.readOnly')}</option>
            </Select>
          </dd>
        </dl>
        <div className="border-t border-line p-4">
          {locked ? (
            <p className="flex items-center gap-2 text-[12.5px] text-muted"><Info className="size-4" /> {t('pages.devices.lockedNote')}</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {device.status === 'blocked' ? (
                <Button variant="primary" onClick={() => act(() => deviceService.unblockDevice(device.id), tr('pages.devices.unblocked', { name: device.name }))}>{t('pages.devices.unblockDevice')}</Button>
              ) : (
                <>
                  <Button icon={<Unplug className="size-3.5" />} disabled={device.status === 'offline'} onClick={() => disconnect(device)}>{t('pages.devices.disconnect')}</Button>
                  <Button variant="danger" icon={<Ban className="size-3.5" />} onClick={() => block(device)}>{t('pages.devices.block')}</Button>
                </>
              )}
            </div>
          )}
          <p className="mt-3 text-[11.5px] text-faint">{t('pages.devices.mockNote')}</p>
        </div>
      </aside>
    </div>
  );
}

export default function DevicesPage() {
  const { t } = useT();
  const q = useDevices();
  const serverInfo = useServerInfo().data;
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('all');
  const list = useMemo(() => (q.data ?? []).filter((d) => filter === 'all' || d.status === filter), [q.data, filter]);
  const openId = params.get('id');
  const open = q.data?.find((d) => d.id === openId);
  const counts = useMemo(() => Object.fromEntries(FILTERS.map((f) => [f, (q.data ?? []).filter((d) => f === 'all' || d.status === f).length])), [q.data]);

  return (
    <div className="pb-8">
      <PageHeader icon={<MonitorSmartphone className="size-4" />} title={t('pages.devices.title')} description={t('pages.devices.description')} />
      <div className="p-4 md:p-6">
        <div className="mb-3 flex flex-wrap gap-1">
          {FILTERS.map((f) => (
            <button key={f} onClick={() => setFilter(f)} className={cn('rounded-md px-2.5 py-1 text-[12.5px] font-medium transition-colors', filter === f ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-hover')}>
              {t(`pages.devices.filter.${f}`)} <span className="text-faint tabular-nums">{counts[f]}</span>
            </button>
          ))}
        </div>
        <Card className="overflow-hidden">
          {q.initialLoading ? (
            <LoadingState />
          ) : q.error ? (
            <ErrorState message={q.error} onRetry={q.refetch} />
          ) : !list.length ? (
            <EmptyState title={t('pages.devices.emptyFilter')} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-[13px]">
                <thead>
                  <tr className="border-b border-line text-left text-[11.5px] text-faint">
                    <th className="px-4 py-2.5 font-medium">{t('pages.devices.col.device')}</th>
                    <th className="px-3 py-2.5 font-medium">{t('pages.devices.col.ipv4')}</th>
                    <th className="px-3 py-2.5 font-medium">{t('pages.common.status')}</th>
                    <th className="px-3 py-2.5 font-medium">{t('pages.common.access')}</th>
                    <th className="px-3 py-2.5 font-medium">{t('pages.devices.col.connectedFor')}</th>
                    <th className="px-3 py-2.5 font-medium">{t('pages.devices.col.lastActivity')}</th>
                    <th className="px-4 py-2.5 text-right font-medium">{t('pages.common.actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {list.map((d) => (
                    <tr key={d.id} className="cursor-pointer hover:bg-hover/60" onClick={() => setParams({ id: d.id })}>
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-3">
                          <div className="flex size-8 items-center justify-center rounded-lg bg-surface-2 text-muted">
                            <DeviceIcon kind={d.kind} />
                          </div>
                          <div className="leading-tight">
                            <p className="font-medium">
                              {d.name} {d.isHost && <Badge tone="accent">{hostDeviceLabel(serverInfo)}</Badge>} {d.isCurrent && <Badge>{t('pages.devices.you')}</Badge>}
                            </p>
                            <p className="text-[11.5px] text-muted">{d.os}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[12.5px] text-muted">{d.ipv4}</td>
                      <td className="px-3 py-2.5">
                        <span className="flex items-center gap-1.5"><StatusDot status={d.status} />{t(`pages.devices.filter.${d.status}`)}</span>
                      </td>
                      <td className="px-3 py-2.5"><AccessBadge level={d.accessLevel} /></td>
                      <td className="px-3 py-2.5 text-muted tabular-nums">{d.status === 'online' || d.status === 'idle' ? formatDuration(d.connectedAt) : '—'}</td>
                      <td className="px-3 py-2.5 text-muted">{relativeTime(d.lastActiveAt)}</td>
                      <td className="px-4 py-2.5" onClick={(e) => e.stopPropagation()}>
                        <div className="flex justify-end gap-1">
                          <IconButton size="sm" label={t('pages.devices.viewDetails')} onClick={() => setParams({ id: d.id })}><Info className="size-4" /></IconButton>
                          {!d.isCurrent && !d.isHost && d.status !== 'blocked' && (
                            <>
                              <IconButton size="sm" label={t('pages.devices.disconnect')} disabled={d.status === 'offline'} onClick={() => disconnect(d)}><Unplug className="size-4" /></IconButton>
                              <IconButton size="sm" label={t('pages.devices.block')} onClick={() => block(d)} className="hover:text-danger"><Ban className="size-4" /></IconButton>
                            </>
                          )}
                          {d.status === 'blocked' && <Button size="sm" variant="ghost" onClick={() => act(() => deviceService.unblockDevice(d.id), tr('pages.devices.unblocked', { name: d.name }))}>{t('pages.devices.unblock')}</Button>}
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
      {open && <DeviceDrawer device={open} onClose={() => setParams({})} />}
    </div>
  );
}
