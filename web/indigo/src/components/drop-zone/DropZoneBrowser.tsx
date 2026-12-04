import { isTreeLocked, protectedHint } from '../../utils/permissions';
import { useCan, isReadOnlyUser } from '../../stores/authStore';
import { useMemo } from 'react';
import { FolderOpen, MoveDown } from 'lucide-react';
import { useBrowser } from '../../stores/browserStore';
import { useFolderContents, useFolderPath } from '../../hooks/useFiles';
import { FileBrowser } from '../files/FileBrowser';
import { EmptyState } from '../common/ui';
import { sortItems } from '../../utils/files';
import { DropZoneToolbar } from './DropZoneToolbar';
import { DropZoneBreadcrumbs } from './DropZoneBreadcrumbs';
import { useT } from '../../i18n';

/** Secondary, fully independent folder browser that reuses the main FileBrowser in compact mode. */
export function DropZoneBrowser({ mobile }: { mobile: boolean }) {
  const { t } = useT();
  const dz = useBrowser((s) => s.dropzone);
  const { navigate, setDropZone } = useBrowser.getState();
  useCan(); // re-render when permissions change
  const contents = useFolderContents(dz.currentFolderId);
  const path = useFolderPath(dz.currentFolderId);
  const pathItems = path.data ?? [];
  const chainIds = useMemo(() => pathItems.map((p) => p.id), [pathItems]);
  const items = useMemo(() => sortItems(contents.data ?? [], 'name', 'asc'), [contents.data]);
  const folder = pathItems[pathItems.length - 1];
  const readOnly = isReadOnlyUser() || pathItems.some(isTreeLocked);
  const lockHint = protectedHint(pathItems.filter((p) => p.protected === 'tree'));
  const collapsed = mobile && dz.mobileSize === 'collapsed';

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <DropZoneToolbar mobile={mobile} title={folder?.name ?? t('dropzone.home')} itemCount={items.length} readOnly={readOnly} folderId={dz.currentFolderId} parentId={folder ? folder.parentId : undefined} />
      {!collapsed && (
        <>
          <DropZoneBreadcrumbs path={pathItems} />
          <FileBrowser
            panel="dropzone"
            compact
            items={items}
            loading={contents.loading}
            error={contents.error && !contents.data ? contents.error : null}
            onRetry={() => navigate('dropzone', null)}
            viewMode={dz.viewMode}
            onViewMode={(v) => setDropZone({ viewMode: v })}
            folderId={dz.currentFolderId}
            chainIds={chainIds}
            readOnly={readOnly}
            lockHint={lockHint}
            onRefresh={contents.refetch}
            dropLabel={t('dropzone.moveInto', { name: folder?.name ?? t('dropzone.home') })}
            emptyState={
              <EmptyState
                icon={<FolderOpen className="size-5" />}
                title={t('dropzone.emptyTitle')}
                description={readOnly ? t('dropzone.emptyReadOnly') : t('dropzone.emptyHint')}
                action={!readOnly && <MoveDown className="size-4 animate-bounce text-faint" />}
              />
            }
          />
        </>
      )}
    </div>
  );
}
