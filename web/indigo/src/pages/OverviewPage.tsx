import { useNavigate } from 'react-router-dom';
import { ArrowRight, ArrowDownToLine, ArrowUpFromLine, Clock, Copy, FolderInput, FolderPlus, Gauge, HardDrive, MonitorSmartphone, Pencil, RotateCcw, FilePen, Share2, Trash, Activity as ActivityIcon, Files, Folder } from 'lucide-react';
import { useActivities, useDevices, useServerInfo, useStorageInfo } from '../hooks/useAppData';
import { useServiceQuery } from '../hooks/useServiceQuery';
import { fileService } from '../services';
import { fileActions } from '../hooks/fileActions';
import { Badge, Button, Card, CardHeader, LoadingState, PageHeader, Progress } from '../components/common/ui';
import { DeviceIcon, StatusDot } from '../components/common/DeviceIcon';
import { FileIcon } from '../components/files/FileIcon';
import type { ActivityType, FileKind } from '../types';
import { kindLabel, formatBytes } from '../utils/files';
import { useT } from '../i18n';
import { formatDate, relativeTime } from '../utils/format';
import { hostDeviceLabel } from '../utils/connection';
import { useAuth, useCan, currentAccessLevel } from '../stores/authStore';

export const KIND_COLORS: Partial<Record<FileKind, string>> = {
  video: '#d946ef',
  image: '#10b981',
  archive: '#eab308',
  audio: '#f97316',
  document: '#3b82f6',
  code: '#8b5cf6',
  unknown: '#71717a',
};

const ACT: Record<ActivityType, { icon: typeof Clock; color: string }> = {
  upload: { icon: ArrowUpFromLine, color: 'text-accent' },
  download: { icon: ArrowDownToLine, color: 'text-success' },
  rename: { icon: Pencil, color: 'text-sky-500' },
  move: { icon: FolderInput, color: 'text-violet-500' },
  create_folder: { icon: FolderPlus, color: 'text-sky-500' },
  delete: { icon: Trash, color: 'text-danger' },
  share: { icon: Share2, color: 'text-amber-500' },
  copy: { icon: Copy, color: 'text-teal-500' },
  restore: { icon: RotateCcw, color: 'text-success' },
  edit: { icon: FilePen, color: 'text-sky-500' },
};

function Stat({ icon, label, value, sub }: { icon: React.ReactNode; label: string; value: string; sub?: string }) {
  return (
    <Card className="min-w-0 p-3 sm:p-4">
      <div className="flex min-w-0 items-center gap-2 text-[12px] text-muted">
        <span className="shrink-0">{icon}</span>
        <span className="truncate">{label}</span>
      </div>
      <p className="mt-2 truncate text-lg font-semibold tracking-tight tabular-nums sm:text-xl">{value}</p>
      {sub && <p className="mt-0.5 truncate text-[12px] text-faint" title={sub}>{sub}</p>}
    </Card>
  );
}

export default function OverviewPage() {
  const { t } = useT();
  const user = useAuth((s) => s.user);
  useCan();
  const access = currentAccessLevel();
  const navigate = useNavigate();
  const storage = useStorageInfo();
  const server = useServerInfo().data;
  const devices = useDevices().data ?? [];
  const activities = useActivities(12);
  const recent = useServiceQuery(() => fileService.getRecentFiles(8), [], ['files']);
  const s = storage.data;
  const pct = s ? (s.usedBytes / s.totalBytes) * 100 : 0;
  const breakdownTotal = s?.breakdown.reduce((a, b) => a + b.bytes, 0) ?? 1;
  const connected = devices.filter((d) => d.status === 'online' || d.status === 'idle');

  return (
    <div className="pb-8">
      <PageHeader
        stackActions
        icon={<Gauge className="size-4" />}
        title={t('pages.overview.title')}
        description={
          server
            ? t('pages.overview.description', { host: '\u0001', platform: server.platformLabel, since: formatDate(server.startedAt, true) })
                .split('\u0001')
                .map((part, i) => (i === 0 ? part : <span key={i}><b className="font-medium text-fg">{server.hostName}</b>{part}</span>))
            : t('pages.overview.loadingServer')
        }
        actions={
          <Button variant="primary" icon={<Files className="size-3.5" />} onClick={() => fileActions.openFolderInMain(null)}>
            {t('pages.overview.browseFiles')}
          </Button>
        }
      />
      <div className="grid min-w-0 grid-cols-1 gap-3 p-3 sm:gap-4 sm:p-4 md:p-6">
        <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
          <Stat icon={<HardDrive className="size-3.5" />} label={t('pages.overview.freeSpace')} value={s ? formatBytes(s.freeBytes) : '—'} sub={s ? t('pages.overview.ofTotal', { total: formatBytes(s.totalBytes) }) : undefined} />
          <Stat icon={<Files className="size-3.5" />} label={t('pages.overview.files')} value={s ? s.fileCount.toLocaleString() : '—'} sub={t('pages.overview.indexedMock')} />
          <Stat icon={<Folder className="size-3.5" />} label={t('pages.overview.folders')} value={s ? s.folderCount.toLocaleString() : '—'} />
          <Stat icon={<MonitorSmartphone className="size-3.5" />} label={t('pages.overview.connectedDevices')} value={String(connected.length)} sub={t('pages.overview.knownDevices', { count: devices.length })} />
        </div>

        <div className="grid min-w-0 grid-cols-1 gap-3 sm:gap-4 xl:grid-cols-3">
          <Card className="min-w-0 xl:col-span-2">
            <CardHeader title={t('pages.overview.storageTitle')} icon={<HardDrive className="size-4" />} subtitle={s ? t('pages.overview.usedOf', { used: formatBytes(s.usedBytes), total: formatBytes(s.totalBytes) }) : undefined} action={<Button size="sm" variant="ghost" onClick={() => navigate('/volumes')}>{t('pages.overview.volumes')} <ArrowRight className="size-3.5" /></Button>} />
            {!s ? (
              <LoadingState />
            ) : (
              <div className="p-3 sm:p-4">
                <div className="mb-2 flex flex-wrap items-end justify-between gap-x-3">
                  <p className="text-xl font-semibold tabular-nums sm:text-2xl">{pct.toFixed(1)}%<span className="ml-1.5 text-[13px] font-normal text-muted">{t('pages.overview.used')}</span></p>
                  <p className="text-[12.5px] text-muted">{t('pages.overview.free', { size: formatBytes(s.freeBytes) })}</p>
                </div>
                <Progress value={pct} className="h-2" tone={pct > 90 ? 'danger' : pct > 75 ? 'warning' : 'accent'} />
                <div className="mt-5 flex h-3 w-full overflow-hidden rounded-full" aria-label={t('pages.overview.storageByType')}>
                  {s.breakdown.map((b) => (
                    <div key={b.kind} title={t('pages.overview.breakdownTooltip', { kind: kindLabel(b.kind), size: formatBytes(b.bytes) })} style={{ width: `${(b.bytes / breakdownTotal) * 100}%`, background: KIND_COLORS[b.kind] }} className="h-full border-r-2 border-surface last:border-0" />
                  ))}
                </div>
                <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2.5 sm:gap-x-6 sm:grid-cols-3 lg:grid-cols-4">
                  {s.breakdown.map((b) => (
                    <div key={b.kind} className="flex items-center gap-2">
                      <span className="size-2.5 shrink-0 rounded-sm" style={{ background: KIND_COLORS[b.kind] }} />
                      <div className="min-w-0 leading-tight">
                        <p className="text-[12.5px]">{t(`pages.overview.kindPlural.${b.kind}`)}</p>
                        <p className="text-[11.5px] text-muted tabular-nums">{formatBytes(b.bytes)}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </Card>

          <Card>
            <CardHeader title={t('pages.overview.connectedDevices')} icon={<MonitorSmartphone className="size-4" />} action={<Button size="sm" variant="ghost" onClick={() => navigate('/devices')}>{t('pages.overview.manage')} <ArrowRight className="size-3.5" /></Button>} />
            <ul className="divide-y divide-line">
              {devices.slice(0, 5).map((d) => (
                <li key={d.id}>
                  <button className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-hover sm:px-4" onClick={() => navigate(`/devices?id=${d.id}`)}>
                    <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-muted">
                      <DeviceIcon kind={d.kind} />
                    </div>
                    <div className="min-w-0 flex-1 leading-tight">
                      <p className="truncate text-[13px] font-medium">{d.name}{d.isHost && <span className="font-normal text-faint"> · {hostDeviceLabel(server)}</span>}{d.isCurrent && <span className="font-normal text-faint"> · {t('pages.overview.you')}</span>}</p>
                      <p className="truncate text-[11.5px] text-muted">{d.os} · <span className="font-mono">{d.ipv4}</span></p>
                    </div>
                    <div className="shrink-0 text-right leading-tight">
                      <span className="flex items-center justify-end gap-1.5 text-[12px]"><StatusDot status={d.status} />{t(`pages.devices.filter.${d.status}`)}</span>
                      <span className="text-[11px] text-faint">{relativeTime(d.lastActiveAt)}</span>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          </Card>
        </div>

        <div className="grid min-w-0 grid-cols-1 gap-3 sm:gap-4 xl:grid-cols-2">
          <Card>
            <CardHeader title={t('pages.overview.recentFiles')} icon={<Clock className="size-4" />} action={<Button size="sm" variant="ghost" onClick={() => navigate('/recent')}>{t('pages.overview.viewAll')} <ArrowRight className="size-3.5" /></Button>} />
            {recent.initialLoading ? (
              <LoadingState />
            ) : (
              <ul className="p-1.5">
                {(recent.data ?? []).map((f) => (
                  <li key={f.id}>
                    <button className="flex w-full min-w-0 items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-hover sm:px-2.5" onDoubleClick={() => fileActions.preview(f, recent.data)} onClick={() => fileActions.preview(f, recent.data)}>
                      <FileIcon item={f} className="size-[18px]" />
                      <div className="min-w-0 flex-1 leading-tight">
                        <p className="truncate text-[13px]">{f.name}</p>
                        <p className="truncate text-[11.5px] text-faint">{f.location}</p>
                      </div>
                      <span className="hidden text-[12px] text-muted tabular-nums sm:block">{formatBytes(f.size)}</span>
                      <span className="shrink-0 text-right text-[11.5px] text-muted sm:w-28 sm:text-[12px]">{formatDate(f.modifiedAt)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card>
            <CardHeader title={t('pages.overview.recentActivity')} icon={<ActivityIcon className="size-4" />} />
            {activities.initialLoading ? (
              <LoadingState />
            ) : (
              <ol className="relative p-3 sm:p-4">
                {(activities.data ?? []).map((a, i, arr) => {
                  const m = ACT[a.type];
                  const I = m.icon;
                  return (
                    <li key={a.id} className="relative flex gap-3 pb-4 last:pb-0">
                      {i < arr.length - 1 && <span className="absolute top-7 bottom-0 left-[13px] w-px bg-line" />}
                      <span className={`z-[1] flex size-7 shrink-0 items-center justify-center rounded-full border border-line bg-surface ${m.color}`}>
                        <I className="size-3.5" />
                      </span>
                      <div className="min-w-0 flex-1 pt-0.5 leading-snug">
                        <p className="text-[13px]">
                          <span className="text-muted">{t(`pages.overview.activity.${a.type}`)}</span> <span className="font-medium break-all">{a.itemName}</span>
                        </p>
                        <p className="text-[11.5px] text-faint">
                          {a.details && <>{a.details} · </>}
                          {a.device} · {relativeTime(a.timestamp)}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </Card>
        </div>
        {server && (
          <p className="flex flex-wrap items-center justify-center gap-1 text-center text-[11.5px] text-faint">
            {t('pages.overview.footer', { version: server.version, name: user?.displayName ?? server.currentUser?.name ?? '' })}{' '}
            <Badge tone={access === 'read-write' ? 'success' : 'warning'}>{t(`common.access.${access}`)}</Badge>
          </p>
        )}
      </div>
    </div>
  );
}
