import { ChevronDown, ChevronUp, CopyCheck, Ellipsis, FolderOpen, FolderPlus, LayoutGrid, Link2, List, Lock, Maximize2, Minimize2, PanelRight, RefreshCw, X } from 'lucide-react';
import { useBrowser } from '../../stores/browserStore';
import { IconButton } from '../common/ui';
import { DropdownMenu } from '../common/Menu';
import { NavButtons } from '../files/FileToolbar';
import { fileActions, canWrite } from '../../hooks/fileActions';
import { emitChange } from '../../services/events';
import { useT } from '../../i18n';

interface Props {
  mobile: boolean;
  title: string;
  itemCount: number;
  readOnly: boolean;
  folderId: string | null;
  /** undefined at root */
  parentId: string | null | undefined;
}

export function DropZoneToolbar({ mobile, title, itemCount, readOnly, folderId, parentId }: Props) {
  const { t } = useT();
  const dz = useBrowser((s) => s.dropzone);
  const { back, forward, navigate, toggleDropZone, setDropZone } = useBrowser.getState();
  const size = dz.mobileSize;

  return (
    <div className="flex h-11 shrink-0 items-center gap-1 border-b border-line px-2">
      <div
        className="flex min-w-0 flex-1 items-center gap-2"
        onClick={() => mobile && size === 'collapsed' && setDropZone({ mobileSize: 'default' })}
      >
        <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent">
          <PanelRight className="size-3.5" />
        </span>
        <div className="min-w-0 leading-tight">
          <p className="text-[11px] font-medium tracking-wide text-faint uppercase">{t('dropzone.title')}</p>
          <p className="flex items-center gap-1 truncate text-[12.5px] font-medium">
            {readOnly && <Lock className="size-3 shrink-0 text-warning" />}
            <span className="truncate">{title}</span>
            <span className="shrink-0 font-normal text-faint">· {itemCount}</span>
          </p>
        </div>
      </div>
      {!(mobile && size === 'collapsed') && (
        <>
          <NavButtons
            size="sm"
            canBack={dz.historyIndex > 0}
            canForward={dz.historyIndex < dz.navigationHistory.length - 1}
            canUp={parentId !== undefined}
            onBack={() => back('dropzone')}
            onForward={() => forward('dropzone')}
            onUp={() => parentId !== undefined && navigate('dropzone', parentId)}
          />
          <IconButton size="sm" label={dz.viewMode === 'grid' ? t('dropzone.listView') : t('dropzone.gridView')} onClick={() => setDropZone({ viewMode: dz.viewMode === 'grid' ? 'list' : 'grid' })}>
            {dz.viewMode === 'grid' ? <List className="size-4" /> : <LayoutGrid className="size-4" />}
          </IconButton>
          <DropdownMenu
            align="right"
            trigger={({ onClick, open }) => (
              <IconButton size="sm" label={t('dropzone.actions')} onClick={onClick} active={open}>
                <Ellipsis className="size-4" />
              </IconButton>
            )}
            items={[
              { key: 'new', label: t('dropzone.newFolderHere'), icon: <FolderPlus />, disabled: readOnly || !canWrite('files.create'), onSelect: () => fileActions.createFolder(folderId, 'dropzone') },
              { key: 'main', label: t('dropzone.openInMain'), icon: <FolderOpen />, onSelect: () => fileActions.openFolderInMain(folderId) },
              { key: 'copyPath', label: t('files.toolbar.copyPath'), icon: <Link2 />, disabled: !folderId, onSelect: () => fileActions.copyFolderPath(folderId) },
              { key: 'dupes', label: t('duplicates.findHere'), icon: <CopyCheck />, disabled: !canWrite('files.read'), onSelect: () => fileActions.findDuplicatesIn(folderId) },
              { key: 'refresh', label: t('dropzone.refresh'), icon: <RefreshCw />, onSelect: () => emitChange('files') },
            ]}
          />
        </>
      )}
      {mobile && (
        <>
          {size !== 'expanded' ? (
            <IconButton size="sm" label={t('dropzone.expand')} onClick={() => setDropZone({ mobileSize: size === 'collapsed' ? 'default' : 'expanded' })}>
              {size === 'collapsed' ? <ChevronUp className="size-4" /> : <Maximize2 className="size-3.5" />}
            </IconButton>
          ) : (
            <IconButton size="sm" label={t('dropzone.shrink')} onClick={() => setDropZone({ mobileSize: 'default' })}>
              <Minimize2 className="size-3.5" />
            </IconButton>
          )}
          {size !== 'collapsed' && (
            <IconButton size="sm" label={t('dropzone.collapse')} onClick={() => setDropZone({ mobileSize: 'collapsed' })}>
              <ChevronDown className="size-4" />
            </IconButton>
          )}
        </>
      )}
      <IconButton size="sm" label={t('dropzone.hide')} onClick={() => toggleDropZone(false)}>
        <X className="size-4" />
      </IconButton>
    </div>
  );
}
