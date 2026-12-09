import { CopyCheck, FolderOpen, HardDrive, Lock, PanelRight, Usb, Cpu, Network } from 'lucide-react';
import { useServerInfo, useStorageInfo } from '../hooks/useAppData';
import { canWrite, fileActions } from '../hooks/fileActions';
import { Badge, Button, Card, LoadingState, PageHeader, Progress } from '../components/common/ui';
import { AccessBadge } from './DevicesPage';
import type { Volume } from '../types';
import { formatBytes } from '../utils/files';
import { goTo } from '../utils/navigation';
import { useT } from '../i18n';

const ICON = { internal: HardDrive, removable: Usb, sdcard: Usb, system: Cpu, network: Network };

export default function VolumesPage() {
  const { t } = useT();
  const s = useStorageInfo();
  const server = useServerInfo().data;
  return (
    <div className="pb-8">
      <PageHeader
        stackActions
        icon={<HardDrive className="size-4" />}
        title={t('pages.volumes.title')}
        description={server ? t('pages.volumes.description', { host: server.hostName, platform: server.platformLabel }) : undefined}
        actions={<Button icon={<CopyCheck className="size-3.5" />} onClick={() => goTo('/duplicates')}>{t('duplicates.title')}</Button>}
      />
      <div className="grid gap-3 p-4 md:grid-cols-2 md:p-6 2xl:grid-cols-3">
        {!s.data ? (
          <LoadingState />
        ) : (
          s.data.volumes.map((v: Volume) => {
            const pct = (v.usedBytes / v.totalBytes) * 100;
            const I = ICON[v.kind] ?? HardDrive;
            return (
              <Card key={v.id} className="flex flex-col p-4">
                <div className="flex items-start gap-3">
                  <div className="flex size-10 items-center justify-center rounded-lg bg-surface-2 text-muted">
                    <I className="size-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-1.5 font-semibold">
                      {v.name} {v.access === 'read-only' && <Lock className="size-3.5 text-warning" />}
                    </p>
                    <p className="truncate font-mono text-[12px] text-muted">{v.mountPath}</p>
                  </div>
                  <Badge>{t(`pages.volumes.kind.${v.kind}`)}</Badge>
                </div>
                <div className="mt-4">
                  <Progress value={pct} tone={pct > 90 ? 'danger' : pct > 75 ? 'warning' : 'accent'} />
                  <div className="mt-1.5 flex justify-between text-[12px] tabular-nums">
                    <span className="text-muted">{t('pages.volumes.used', { size: formatBytes(v.usedBytes) })}</span>
                    <span className="text-faint">{t('pages.volumes.freeOf', { free: formatBytes(v.totalBytes - v.usedBytes), total: formatBytes(v.totalBytes) })}</span>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px] text-muted">
                  <AccessBadge level={v.access} />
                  <span>{v.fileSystem}</span>
                  {v.note && <span className="text-faint">· {v.note}</span>}
                </div>
                <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-3">
                  <Button size="sm" icon={<FolderOpen className="size-3.5" />} onClick={() => fileActions.openFolderInMain(v.rootFolderId)}>{t('pages.volumes.open')}</Button>
                  <Button size="sm" variant="ghost" icon={<PanelRight className="size-3.5" />} onClick={() => fileActions.openInDropZone(v.rootFolderId)}>{t('pages.volumes.openInDropZone')}</Button>
                  <Button size="sm" variant="ghost" icon={<CopyCheck className="size-3.5" />} disabled={!v.rootFolderId || !canWrite('files.read')} onClick={() => v.rootFolderId && fileActions.findDuplicates({ id: v.rootFolderId, name: v.name })}>{t('duplicates.find')}</Button>
                </div>
              </Card>
            );
          })
        )}
      </div>
    </div>
  );
}
