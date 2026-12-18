import {
  CopyCheck,
  ArrowDownWideNarrow,
  FolderX,
  FileArchive,
  PackageOpen,
  FilePen,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Download,
  Eye,
  FolderInput,
  FolderOpen,
  FolderPlus,
  FolderSymlink,
  Info,
  LayoutGrid,
  List,
  PanelRight,
  Pencil,
  RefreshCw,
  Scissors,
  Share2,
  SquareCheck,
  Star,
  Trash,
  Upload,
  X,
  Link2,
  MonitorUp,
  LayoutDashboard,
} from 'lucide-react';
import type { MenuItem } from '../common/Menu';
import type { FileItem, PanelId } from '../../types';
import { fileActions, canWrite } from '../../hooks/fileActions';
import { isItemLocked, isTreeLocked, protectedHint } from '../../utils/permissions';
import { useUi } from '../../stores/uiStore';
import { useBrowser } from '../../stores/browserStore';
import { isArchive, isEditable, isPreviewable } from '../../utils/files';
import { t } from '../../i18n';
import { canRevealOnHost } from '../../utils/hostClient';

const MOD = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';

interface ItemMenuCtx {
  item: FileItem;
  selection: FileItem[];
  panel: PanelId;
  siblings: FileItem[];
  /** true when the parent folder is read-only */
  readOnly?: boolean;
}

/** Context menu for a file or folder (or a multi-selection). */
export function buildItemMenu({ item, selection, panel, siblings, readOnly }: ItemMenuCtx): MenuItem[] {
  const multi = selection.length > 1;
  const sel = multi ? selection : [item];
  const isFolder = item.type === 'folder' && !multi;
  const write = canWrite() && !readOnly;
  const selLocked = sel.some(isItemLocked);
  const selHint = protectedHint(sel);
  const dzOpen = useBrowser.getState().dropzone.isOpen;
  const clip = useUi.getState().clipboard;
  const allStarred = sel.every((s) => s.isStarred);

  return [
    { key: 'open', label: isFolder ? t('files.contextMenu.open') : t('files.contextMenu.openPreview'), icon: isFolder ? <FolderOpen /> : <Eye />, shortcut: 'Enter', hidden: multi, onSelect: () => fileActions.openItem(item, panel, siblings) },
    // Only for folders: open inside the secondary browser without touching the main panel.
    { key: 'edit', label: t('files.contextMenu.edit'), icon: <FilePen />, hidden: multi || !isEditable(item), disabled: !write || !canWrite('files.upload') || isItemLocked(item), title: protectedHint([item]), onSelect: () => fileActions.edit(item) },
    { key: 'dz', label: t('files.contextMenu.openInDropZone'), icon: <PanelRight />, hidden: !isFolder || panel === 'dropzone', onSelect: () => fileActions.openInDropZone(item.id) },
    { key: 'main', label: t('files.contextMenu.openInMain'), icon: <FolderOpen />, hidden: !isFolder || panel !== 'dropzone', onSelect: () => fileActions.openFolderInMain(item.id) },
    { key: 'loc', label: t('files.contextMenu.showInFolder'), icon: <FolderSymlink />, hidden: multi || !item.location, onSelect: () => fileActions.showInFolder(item) },
    { key: 'reveal', label: t('files.contextMenu.showOnHost'), icon: <MonitorUp />, hidden: multi || !canRevealOnHost() || !!item.isTrashed, onSelect: () => fileActions.reveal(item) },
    { key: 's1', separator: true },
    { key: 'download', label: multi ? t('files.contextMenu.downloadMany', { count: sel.length }) : t('files.contextMenu.download'), icon: <Download />, hint: multi || isFolder ? t('files.contextMenu.zipHint') : undefined, onSelect: () => fileActions.download(sel) },
    { key: 'share', label: t('files.contextMenu.share'), icon: <Share2 />, hidden: multi, disabled: !canWrite('files.download'), onSelect: () => fileActions.share(item) },
    { key: 'star', label: allStarred ? t('files.contextMenu.removeStar') : t('files.contextMenu.addStar'), icon: <Star />, disabled: !canWrite('files.star'), onSelect: () => fileActions.toggleStar(sel) },
    { key: 's2', separator: true },
    { key: 'rename', label: multi ? t('files.contextMenu.renameMany', { count: sel.length }) : t('files.contextMenu.rename'), icon: <Pencil />, shortcut: 'F2', disabled: !write || !canWrite('files.rename') || selLocked, title: multi ? selHint : protectedHint([item]), onSelect: () => (multi ? fileActions.renameMany(sel) : fileActions.rename(item)) },
    { key: 'dup', label: multi ? t('files.contextMenu.duplicateMany', { count: sel.length }) : t('files.contextMenu.duplicate'), icon: <CopyPlus />, shortcut: `${MOD}D`, disabled: !write || !canWrite('files.copy'), onSelect: () => fileActions.duplicate(sel) },
    { key: 'copy', label: t('files.contextMenu.copy'), icon: <Copy />, shortcut: `${MOD}C`, onSelect: () => fileActions.copyToClipboard(sel, 'copy') },
    { key: 'cut', label: t('files.contextMenu.cut'), icon: <Scissors />, shortcut: `${MOD}X`, disabled: !write || !canWrite('files.move') || selLocked, title: selHint, onSelect: () => fileActions.copyToClipboard(sel, 'cut') },
    { key: 'pasteInto', label: t('files.contextMenu.pasteInto'), icon: <ClipboardPaste />, hidden: !isFolder || !clip, disabled: !canWrite(clip?.mode === 'cut' ? 'files.move' : 'files.copy') || isTreeLocked(item), title: protectedHint([item]), onSelect: () => fileActions.paste(item.id) },
    { key: 'moveTo', label: t('files.contextMenu.moveTo'), icon: <FolderInput />, disabled: !write || !canWrite('files.move') || selLocked, title: selHint, onSelect: () => fileActions.moveTo(sel, 'move') },
    { key: 'copyTo', label: t('files.contextMenu.copyTo'), icon: <Copy />, disabled: !canWrite('files.copy'), onSelect: () => fileActions.moveTo(sel, 'copy') },
    { key: 'moveDz', label: t('files.contextMenu.moveToDropZone'), icon: <PanelRight />, hidden: panel === 'dropzone', disabled: !dzOpen || !write || !canWrite('files.move') || selLocked, title: dzOpen ? selHint : t('files.contextMenu.dropZoneClosed'), onSelect: () => fileActions.moveToDropZone(sel) },
    { key: 'copyDz', label: t('files.contextMenu.copyToDropZone'), icon: <PanelRight />, hidden: panel === 'dropzone', disabled: !dzOpen || !canWrite('files.copy'), title: dzOpen ? undefined : t('files.contextMenu.dropZoneClosed'), onSelect: () => fileActions.copyToDropZone(sel) },
    { key: 'copyPath', label: multi ? t('files.contextMenu.copyPaths') : t('files.contextMenu.copyPath'), icon: <Link2 />, onSelect: () => fileActions.copyPath(sel) },
    { key: 'extract', label: t('files.contextMenu.extract'), icon: <PackageOpen />, hidden: multi || item.type !== 'file' || !isArchive(item), disabled: !write || !canWrite('files.extract'), onSelect: () => fileActions.extract(item) },
    { key: 'compress', label: multi ? t('files.contextMenu.compressMany', { count: sel.length }) : t('files.contextMenu.compress'), icon: <FileArchive />, disabled: !write || !canWrite('files.archive'), onSelect: () => fileActions.compress(sel) },
    { key: 's3', separator: true },
    { key: 'sizes', label: t('files.contextMenu.sizeMap'), icon: <LayoutDashboard />, hidden: multi || item.type !== 'folder', onSelect: () => fileActions.openInSizeMap(item.id) },
    { key: 'dupes', label: t('duplicates.find'), icon: <CopyCheck />, hidden: !sel.every((s) => s.type === 'folder'), disabled: !canWrite('files.read'), onSelect: () => fileActions.findDuplicates(sel) },
    { key: 'empty', label: t('duplicates.emptyItems.find'), icon: <FolderX />, hidden: !sel.every((s) => s.type === 'folder'), disabled: !canWrite('files.read'), onSelect: () => fileActions.findEmpty(sel) },
    { key: 'large', label: t('duplicates.largeItems.find'), icon: <ArrowDownWideNarrow />, hidden: !sel.every((s) => s.type === 'folder'), disabled: !canWrite('files.read'), onSelect: () => fileActions.findLarge(sel) },
    { key: 'info', label: t('files.contextMenu.info'), icon: <Info />, shortcut: 'Alt+Enter', onSelect: () => fileActions.info(sel) },
    { key: 'preview', label: t('files.contextMenu.preview'), icon: <Eye />, shortcut: 'Space', hidden: multi || !isPreviewable(item), onSelect: () => fileActions.preview(item, siblings) },
    { key: 's4', separator: true },
    { key: 'trash', label: multi ? t('files.contextMenu.trashMany', { count: sel.length }) : t('files.contextMenu.trash'), icon: <Trash />, shortcut: 'Del', danger: true, disabled: !write || !canWrite('files.trash') || selLocked, title: selHint, onSelect: () => fileActions.trash(sel) },
    { key: 'perm', label: t('files.contextMenu.deletePermanently'), icon: <X />, shortcut: 'Shift+Del', danger: true, disabled: !write || !canWrite('files.deletePermanent') || selLocked, title: selHint, onSelect: () => fileActions.deletePermanently(sel) },
  ];
}

interface BgMenuCtx {
  folderId: string | null;
  panel: PanelId;
  readOnly?: boolean;
  /** Tooltip when the folder is a protected system location. */
  lockHint?: string;
  onUpload?: () => void;
  onUploadFolder?: () => void;
  onSelectAll: () => void;
  onRefresh: () => void;
  viewMode: 'grid' | 'list';
  onViewMode: (v: 'grid' | 'list') => void;
}

/** Context menu for empty space in a panel. */
export function buildBackgroundMenu(c: BgMenuCtx): MenuItem[] {
  const write = canWrite() && !c.readOnly;
  const clip = useUi.getState().clipboard;
  return [
    { key: 'new', label: t('files.contextMenu.newFolder'), icon: <FolderPlus />, shortcut: `${MOD}Shift+N`, disabled: !write || !canWrite('files.create'), title: c.lockHint, onSelect: () => fileActions.createFolder(c.folderId, c.panel) },
    { key: 'up', label: t('files.contextMenu.uploadFiles'), icon: <Upload />, hidden: !c.onUpload, disabled: !write || !canWrite('files.upload'), title: c.lockHint, onSelect: c.onUpload },
    { key: 'upf', label: t('files.contextMenu.uploadFolder'), icon: <FolderInput />, hidden: !c.onUploadFolder, disabled: !write || !canWrite('files.upload'), title: c.lockHint, onSelect: c.onUploadFolder },
    { key: 'paste', label: clip ? t('files.contextMenu.pasteMany', { count: clip.ids.length }) : t('files.contextMenu.paste'), icon: <ClipboardPaste />, shortcut: `${MOD}V`, disabled: !clip || !write || !canWrite(clip.mode === 'cut' ? 'files.move' : 'files.copy'), title: c.lockHint, onSelect: () => fileActions.paste(c.folderId) },
    { key: 's1', separator: true },
    { key: 'all', label: t('files.contextMenu.selectAll'), icon: <SquareCheck />, shortcut: `${MOD}A`, onSelect: c.onSelectAll },
    { key: 'grid', label: t('files.contextMenu.gridView'), icon: <LayoutGrid />, checked: c.viewMode === 'grid', onSelect: () => c.onViewMode('grid') },
    { key: 'list', label: t('files.contextMenu.listView'), icon: <List />, checked: c.viewMode === 'list', onSelect: () => c.onViewMode('list') },
    { key: 'sizes', label: t('files.contextMenu.sizeMapHere'), icon: <LayoutDashboard />, hidden: !c.folderId, onSelect: () => c.folderId && fileActions.openInSizeMap(c.folderId) },
    { key: 'dupes', label: t('duplicates.findHere'), icon: <CopyCheck />, disabled: !canWrite('files.read'), onSelect: () => fileActions.findDuplicatesIn(c.folderId) },
    { key: 'empty', label: t('duplicates.emptyItems.findHere'), icon: <FolderX />, disabled: !canWrite('files.read'), onSelect: () => fileActions.findEmptyIn(c.folderId) },
    { key: 'large', label: t('duplicates.largeItems.findHere'), icon: <ArrowDownWideNarrow />, disabled: !canWrite('files.read'), onSelect: () => fileActions.findLargeIn(c.folderId) },
    { key: 'refresh', label: t('files.contextMenu.refresh'), icon: <RefreshCw />, onSelect: c.onRefresh },
  ];
}
