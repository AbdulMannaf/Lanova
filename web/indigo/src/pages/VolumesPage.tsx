import { ArrowDownWideNarrow, ChevronDown, ChevronRight, CopyCheck, FolderX, LayoutDashboard, Wrench, HardDrive, Lock, PanelRight, SquareArrowOutUpRight, Usb, Cpu, Network } from 'lucide-react';
import { useServerInfo, useStorageInfo } from '../hooks/useAppData';
import { canWrite, fileActions } from '../hooks/fileActions';
import { Badge, Button, Card, LoadingState, PageHeader, Progress } from '../components/common/ui';
import { DropdownMenu } from '../components/common/Menu';
import { AccessBadge } from './DevicesPage';
import type { Volume } from '../types';
import { formatBytes } from '../utils/files';
import { goTo } from '../utils/navigation';
import { useT } from '../i18n';
import { cn } from '../utils/format';

const root = (v: Volume) => ({ id: v.rootFolderId as string, name: v.name });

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
              <Card key={v.id} className="flex min-w-0 flex-col p-0">
                {/* Everything above the line opens the volume; the arrow is the keyboard target. */}
                <div
                  className={cn('group/vol flex-1 rounded-t-[inherit] p-4 pb-0', v.rootFolderId && 'cursor-pointer hover:bg-hover/50')}
                  onClick={(e) => v.rootFolderId && !(e.target as HTMLElement).closest('button') && fileActions.openFolderInMain(v.rootFolderId)}
                >
                <div className="flex items-start gap-3">
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-muted">
                    <I className="size-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    {/* Long names and paths wrap instead of widening the page on phones. */}
                    <p className="font-semibold [overflow-wrap:anywhere]">
                      {v.name} {v.access === 'read-only' && <Lock className="inline size-3.5 align-[-2px] text-warning" />}
                    </p>
                    <p className="font-mono text-[12px] text-muted [overflow-wrap:anywhere]">{v.mountPath}</p>
                  </div>
                  <Badge className="shrink-0">{t(`pages.volumes.kind.${v.kind}`)}</Badge>
                  {v.rootFolderId && (
                    <button
                      type="button"
                      onClick={() => fileActions.openFolderInMain(v.rootFolderId)}
                      aria-label={t('pages.volumes.openHint', { name: v.name })}
                      title={t('pages.volumes.open')}
                      className="-mt-1 -mr-1 flex size-8 shrink-0 items-center justify-center rounded-lg text-muted group-hover/vol:text-accent hover:bg-hover"
                    >
                      <ChevronRight className="size-4.5" />
                    </button>
                  )}
                </div>
                <div className="mt-4">
                  <Progress value={pct} tone={pct > 90 ? 'danger' : pct > 75 ? 'warning' : 'accent'} />
                  <div className="mt-1.5 flex flex-wrap justify-between gap-x-3 text-[12px] tabular-nums">
                    <span className="text-muted">{t('pages.volumes.used', { size: formatBytes(v.usedBytes) })}</span>
                    <span className="text-faint">{t('pages.volumes.freeOf', { free: formatBytes(v.totalBytes - v.usedBytes), total: formatBytes(v.totalBytes) })}</span>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px] text-muted">
                  <AccessBadge level={v.access} />
                  <span>{v.fileSystem}</span>
                  {v.note && <span className="text-faint">· {v.note}</span>}
                </div>
                </div>
                <div className="mx-4 mt-4 mb-4 flex flex-wrap gap-2 border-t border-line pt-3">
                  <DropdownMenu
                    trigger={({ onClick, open }) => (
                      <Button size="sm" variant="ghost" icon={<SquareArrowOutUpRight className="size-3.5" />} aria-expanded={open} disabled={!v.rootFolderId} onClick={onClick}>
                        {t('pages.volumes.openIn')}
                        <ChevronDown className="size-3.5" />
                      </Button>
                    )}
                    items={[
                      { key: 'drop', label: t('pages.volumes.dropZone'), icon: <PanelRight />, onSelect: () => fileActions.openInDropZone(v.rootFolderId) },
                      { key: 'sizes', label: t('layout.nav.sizes'), icon: <LayoutDashboard />, onSelect: () => v.rootFolderId && goTo(`/sizes?folder=${encodeURIComponent(v.rootFolderId)}`) },
                    ]}
                  />
                  <DropdownMenu
                    trigger={({ onClick, open }) => (
                      <Button size="sm" variant="ghost" icon={<Wrench className="size-3.5" />} aria-expanded={open} disabled={!v.rootFolderId || !canWrite('files.read')} onClick={onClick}>
                        {t('layout.nav.tools')}
                        <ChevronDown className="size-3.5" />
                      </Button>
                    )}
                    items={[
                      { key: 'dupes', label: t('duplicates.find'), icon: <CopyCheck />, onSelect: () => v.rootFolderId && fileActions.findDuplicates(root(v)) },
                      { key: 'empty', label: t('duplicates.emptyItems.find'), icon: <FolderX />, onSelect: () => v.rootFolderId && fileActions.findEmpty(root(v)) },
                      { key: 'large', label: t('duplicates.largeItems.find'), icon: <ArrowDownWideNarrow />, onSelect: () => v.rootFolderId && fileActions.findLarge(root(v)) },
                    ]}
                  />
                </div>
              </Card>
            );
          })
        )}
      </div>
    </div>
  );
}
