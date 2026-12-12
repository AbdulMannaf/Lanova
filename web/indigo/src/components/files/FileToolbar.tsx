import { cloneElement, forwardRef, useLayoutEffect, useRef, useState } from 'react';
import { useBrowser } from '../../stores/browserStore';
import {
  ArrowDownUp,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ClipboardCopy,
  Info,
  Pencil,
  Scissors,
  Share2,
  Check,
  ClipboardPaste,
  Copy,
  CopyCheck,
  ArrowDownWideNarrow,
  FolderX,
  CopyPlus,
  MonitorUp,
  FileArchive,
  PackageOpen,
  Download,
  Ellipsis,
  FolderInput,
  FolderPlus,
  Funnel,
  Globe,
  Keyboard,
  LayoutGrid,
  Link2,
  List,
  Lock,
  PanelRight,
  RefreshCw,
  Search,
  SquareCheck,
  Star,
  Trash,
  Upload,
  X,
} from 'lucide-react';
import type { DateFilter, FileItem, FileKind, PanelId, SortField, ViewMode } from '../../types';
import { Badge, Button, IconButton } from '../common/ui';
import { DropdownMenu, type MenuItem } from '../common/Menu';
import { useUi } from '../../stores/uiStore';
import { t as tr, useT } from '../../i18n';
import { cn } from '../../utils/format';
import { fileActions, canWrite } from '../../hooks/fileActions';
import { isItemLocked, protectedHint } from '../../utils/permissions';
import { dialogs } from '../../stores/dialogStore';
import { FileIcon } from './FileIcon';
import { isArchive } from '../../utils/files';
import { canRevealOnHost } from '../../utils/hostClient';
import { copyText } from '../../utils/format';
import { toast } from '../../stores/toastStore';
import { PathInfo } from '../common/PathInfo';

/** Copies a folder's name and says so. */
async function copyName(name: string) {
  if (await copyText(name)) toast.success(tr('files.toolbar.nameCopied'), name);
  else toast.error(tr('actions.copyPath.failed'));
}

const KINDS: FileKind[] = ['folder', 'image', 'video', 'audio', 'pdf', 'document', 'spreadsheet', 'presentation', 'text', 'code', 'archive', 'unknown'];
const DATES: DateFilter[] = ['any', 'today', 'week', 'month', 'year', 'older'];
const SORTS: SortField[] = ['name', 'modifiedAt', 'size', 'type'];
const sortLabel = (s: SortField) => tr(`files.sorts.${s}`);

export function NavButtons({ canBack, canForward, canUp, onBack, onForward, onUp, size = 'md' }: { canBack: boolean; canForward: boolean; canUp: boolean; onBack: () => void; onForward: () => void; onUp: () => void; size?: 'sm' | 'md' }) {
  const { t } = useT();
  return (
    <div className="flex shrink-0 items-center">
      <IconButton size={size} label={t('files.toolbar.back')} disabled={!canBack} onClick={onBack}>
        <ArrowLeft className="size-4" />
      </IconButton>
      <IconButton size={size} label={t('files.toolbar.forward')} disabled={!canForward} onClick={onForward}>
        <ArrowRight className="size-4" />
      </IconButton>
      <IconButton size={size} label={t('files.toolbar.up')} disabled={!canUp} onClick={onUp}>
        <ArrowUp className="size-4" />
      </IconButton>
    </div>
  );
}

interface ToolbarProps {
  title: string;
  count: { files: number; folders: number; shown: number };
  folder: FileItem | null;
  folderId: string | null;
  readOnly: boolean;
  /** Tooltip when the open folder is a protected system location. */
  lockHint?: string;
  searchActive: boolean;
  onUpload: () => void;
  onUploadFolder: () => void;
  onRefresh: () => void;
  onSelectAll: () => void;
  allItems: FileItem[];
}

export const FileToolbar = forwardRef<HTMLInputElement, ToolbarProps>(function FileToolbar({ title, count, folder, folderId, readOnly, lockHint, searchActive, onUpload, onUploadFolder, onRefresh, onSelectAll, allItems }, searchRef) {
  const { t } = useT();
  const ui = useUi();
  const [searchFocused, setSearchFocused] = useState(false);
  const searchInput = useRef<HTMLInputElement | null>(null);
  const write = canWrite() && !readOnly;
  const filterCount = ui.kindFilter.length + (ui.dateFilter !== 'any' ? 1 : 0);

  const filterItems: MenuItem[] = [
    ...KINDS.map((k) => ({
      key: k,
      label: t(`files.filterKinds.${k}`),
      icon: ui.kindFilter.includes(k) ? <Check className="text-accent" /> : <FileIcon kind={k} />,
      onSelect: () => ui.set({ kindFilter: ui.kindFilter.includes(k) ? ui.kindFilter.filter((x) => x !== k) : [...ui.kindFilter, k] }),
    })),
    { key: 'sep', separator: true },
    { key: 'date', label: t('files.toolbar.modified'), submenu: DATES.map((d) => ({ key: d, label: t(`files.dates.${d}`), checked: ui.dateFilter === d, onSelect: () => ui.set({ dateFilter: d }) })) },
    { key: 'clear', label: t('files.toolbar.clearFilters'), icon: <X />, disabled: !filterCount, onSelect: () => ui.set({ kindFilter: [], dateFilter: 'any' }) },
  ];

  const sortItemsMenu: MenuItem[] = [
    ...SORTS.map((s) => ({ key: s, label: sortLabel(s), checked: ui.sortField === s, onSelect: () => ui.set({ sortField: s }) })),
    { key: 'sep', separator: true },
    { key: 'asc', label: t('files.toolbar.ascending'), checked: ui.sortDir === 'asc', onSelect: () => ui.set({ sortDir: 'asc' }) },
    { key: 'desc', label: t('files.toolbar.descending'), checked: ui.sortDir === 'desc', onSelect: () => ui.set({ sortDir: 'desc' }) },
  ];

  const moreItems: MenuItem[] = [
    { key: 'all', label: t('files.toolbar.selectAll'), icon: <SquareCheck />, shortcut: 'Ctrl+A', onSelect: onSelectAll },
    { key: 'paste', label: ui.clipboard ? t('files.toolbar.pasteMany', { count: ui.clipboard.ids.length }) : t('files.toolbar.paste'), icon: <ClipboardPaste />, shortcut: 'Ctrl+V', disabled: !ui.clipboard || !write || !canWrite(ui.clipboard.mode === 'cut' ? 'files.move' : 'files.copy'), title: lockHint, onSelect: () => fileActions.paste(folderId) },
    { key: 'dz', label: t('files.toolbar.openInDropZone'), icon: <PanelRight />, onSelect: () => fileActions.openInDropZone(folderId) },
    { key: 'copyPath', label: t('files.toolbar.copyPath'), icon: <Link2 />, disabled: !folderId, onSelect: () => fileActions.copyFolderPath(folderId) },
    // The open folder itself (not at the top level).
    { key: 'copyName', label: t('files.toolbar.copyFolderName'), icon: <ClipboardCopy />, hidden: !folder, onSelect: () => folder && void copyName(folder.name) },
    { key: 'dl', label: t('files.toolbar.downloadFolder'), icon: <Download />, hidden: !folder, onSelect: () => folder && fileActions.download([folder]) },
    { key: 'sepFolder', separator: true, hidden: !folder },
    { key: 'fstar', label: folder?.isStarred ? t('files.contextMenu.removeStar') : t('files.contextMenu.addStar'), icon: <Star />, hidden: !folder, disabled: !canWrite('files.star'), onSelect: () => folder && fileActions.toggleStar([folder]) },
    { key: 'fshare', label: t('files.contextMenu.share'), icon: <Share2 />, hidden: !folder, disabled: !canWrite('files.download'), onSelect: () => folder && fileActions.share(folder) },
    { key: 'fmove', label: t('files.contextMenu.moveTo'), icon: <FolderInput />, hidden: !folder, disabled: !canWrite('files.move') || !folder || isItemLocked(folder), title: folder ? protectedHint([folder]) : undefined, onSelect: () => folder && fileActions.moveTo([folder], 'move') },
    { key: 'fcopy', label: t('files.contextMenu.copyTo'), icon: <Copy />, hidden: !folder, disabled: !canWrite('files.copy'), onSelect: () => folder && fileActions.moveTo([folder], 'copy') },
    { key: 'fdup', label: t('files.contextMenu.duplicate'), icon: <CopyPlus />, hidden: !folder, disabled: !canWrite('files.copy'), onSelect: () => folder && fileActions.duplicate(folder) },
    { key: 'frename', label: t('files.contextMenu.rename'), icon: <Pencil />, hidden: !folder, disabled: !canWrite('files.rename') || !folder || isItemLocked(folder), title: folder ? protectedHint([folder]) : undefined, onSelect: () => folder && fileActions.rename(folder) },
    { key: 'freveal', label: t('files.contextMenu.showOnHost'), icon: <MonitorUp />, hidden: !folder || !canRevealOnHost(), onSelect: () => folder && fileActions.reveal(folder) },
    { key: 'finfo', label: t('files.contextMenu.info'), icon: <Info />, hidden: !folder, onSelect: () => folder && fileActions.info(folder) },
    { key: 'dlall', label: t('files.toolbar.downloadAll'), icon: <Download />, disabled: !allItems.length, onSelect: () => fileActions.download(allItems) },
    { key: 'sep', separator: true },
    { key: 'dupes', label: t('duplicates.findHere'), icon: <CopyCheck />, disabled: !canWrite('files.read'), onSelect: () => fileActions.findDuplicates(folder) },
    { key: 'empty', label: t('duplicates.emptyItems.findHere'), icon: <FolderX />, disabled: !canWrite('files.read'), onSelect: () => fileActions.findEmpty(folder) },
    { key: 'large', label: t('duplicates.largeItems.findHere'), icon: <ArrowDownWideNarrow />, disabled: !canWrite('files.read'), onSelect: () => fileActions.findLarge(folder) },
    { key: 'refresh', label: t('files.toolbar.refresh'), icon: <RefreshCw />, onSelect: onRefresh },
    { key: 'keys', label: t('files.toolbar.shortcuts'), icon: <Keyboard />, shortcut: '?', onSelect: () => dialogs.shortcuts() },
  ];

  return (
    <div className="flex flex-col gap-3 border-b border-line px-3 pt-3 pb-3 md:px-4">
      {/* Phones: the buttons stay on the right; a long name is cut short (the info button shows it
          whole) and the counts go below it. */}
      <div className="flex items-start gap-x-3 gap-y-2 sm:items-center">
        <div className="mr-auto flex min-w-0 flex-1 flex-col gap-x-2 sm:flex-row sm:items-center">
          <div className="flex min-w-0 items-center gap-1">
            <h1 className="truncate text-[17px] font-semibold tracking-tight" title={title}>{title}</h1>
            <span className="sm:hidden">
              <PathInfo path={title} heading={t('files.toolbar.folderName')} label={t('files.toolbar.showFolderName')} copyLabel={t('files.toolbar.copyFolderName')} />
            </span>
          </div>
          <span className="shrink-0 text-[12.5px] text-muted">
            {t('files.toolbar.counts', { folders: t('files.toolbar.folders', { count: count.folders }), files: t('files.toolbar.files', { count: count.files }) })}
            {count.shown !== count.files + count.folders && <span className="text-faint"> · {t('files.toolbar.shown', { count: count.shown })}</span>}
          </span>
          {readOnly && (
            <Badge tone="warning" title={lockHint}>
              <Lock className="size-3" /> {t('files.toolbar.readOnly')}
            </Badge>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <DropdownMenu
            align="right"
            trigger={({ onClick }) => (
              <span title={lockHint} className="inline-flex">
                <Button size="sm" variant="primary" icon={<Upload className="size-3.5" />} onClick={onClick} disabled={!write || !canWrite('files.upload')}>
                  <span className="hidden sm:inline">{t('files.toolbar.upload')}</span>
                </Button>
              </span>
            )}
            items={[
              { key: 'f', label: t('files.toolbar.uploadFiles'), icon: <Upload />, onSelect: onUpload },
              { key: 'd', label: t('files.toolbar.uploadFolder'), icon: <FolderInput />, onSelect: onUploadFolder },
            ]}
          />
          <span title={lockHint} className="inline-flex">
            <Button size="sm" icon={<FolderPlus className="size-3.5" />} onClick={() => fileActions.createFolder(folderId, 'main')} disabled={!write || !canWrite('files.create')} title={lockHint ?? t('files.toolbar.newFolderTitle')}>
              <span className="hidden sm:inline">{t('files.toolbar.newFolder')}</span>
            </Button>
          </span>
          <DropdownMenu
            align="right"
            items={moreItems}
            trigger={({ onClick, open }) => (
              <IconButton label={t('files.toolbar.moreActions')} onClick={onClick} active={open}>
                <Ellipsis className="size-4" />
              </IconButton>
            )}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div
          className="relative flex min-w-[180px] flex-1 items-center"
          // The scope and clear buttons belong to the search box: it stays expanded while they are used.
          onFocus={() => setSearchFocused(true)}
          onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setSearchFocused(false)}
          onMouseDown={(e) => e.target !== searchInput.current && (e.target as HTMLElement).closest('button') && e.preventDefault()}
        >
          <Search aria-hidden className="pointer-events-none absolute left-2.5 z-[1] size-3.5 text-faint" />
          <input
            ref={(el) => {
              searchInput.current = el;
              if (typeof searchRef === 'function') searchRef(el);
              else if (searchRef) searchRef.current = el;
            }}
            value={ui.search}
            onChange={(e) => ui.set({ search: e.target.value })}
            onKeyDown={(e) => e.key === 'Escape' && (ui.set({ search: '' }), (e.target as HTMLInputElement).blur())}
            placeholder={ui.globalSearch ? t('files.toolbar.searchAll') : t('files.toolbar.searchIn', { folder: title })}
            aria-label={t('files.toolbar.searchAria')}
            className="h-8 w-full rounded-md border border-line bg-surface pr-[118px] pl-8 text-[13px] outline-none placeholder:text-faint focus:border-accent focus:ring-2 focus:ring-accent-soft"
          />
          <div className="absolute right-1 flex items-center gap-0.5">
            {ui.search && (
              <IconButton size="sm" label={t('files.toolbar.clearSearch')} onClick={() => ui.set({ search: '' })} className="size-6">
                <X className="size-3.5" />
              </IconButton>
            )}
            <button
              type="button"
              onClick={() => ui.set({ globalSearch: !ui.globalSearch })}
              title={t('files.toolbar.toggleScope')}
              className={cn('flex h-6 items-center gap-1 rounded px-1.5 text-[11.5px] font-medium transition-colors', ui.globalSearch ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-hover')}
            >
              <Globe className="size-3 -translate-y-px" /> {ui.globalSearch ? t('files.toolbar.scopeAll') : t('files.toolbar.scopeFolder')}
            </button>
          </div>
        </div>
        {/* Phones: while the search box has focus it gets the whole row. */}
        <div className={cn('flex items-center gap-2', searchFocused && 'max-sm:hidden')}>
        <DropdownMenu
          items={filterItems}
          minWidth={200}
          trigger={({ onClick, open }) => (
            <Button size="sm" variant={filterCount ? 'outline' : 'ghost'} onClick={onClick} icon={<Funnel className="size-3.5" />} aria-label={filterCount ? t('files.toolbar.filterCount', { count: filterCount }) : t('files.toolbar.filter')} className={cn(open && 'bg-hover', filterCount > 0 && 'border-accent/50 text-accent')}>
              {/* Phones: icon (and the number of active filters) only. */}
              <span className="max-sm:hidden">{filterCount ? t('files.toolbar.filterCount', { count: filterCount }) : t('files.toolbar.filter')}</span>
              {filterCount > 0 && <span className="text-[11px] font-semibold tabular-nums sm:hidden">{filterCount}</span>}
            </Button>
          )}
        />
        <DropdownMenu
          items={sortItemsMenu}
          trigger={({ onClick, open }) => (
            <Button size="sm" variant="ghost" onClick={onClick} icon={<ArrowDownUp className="size-3.5" />} className={cn(open && 'bg-hover')}>
              <span className="hidden sm:inline">{sortLabel(ui.sortField)}</span>
            </Button>
          )}
        />
        <div className="flex items-center rounded-md border border-line p-0.5" role="group" aria-label={t('files.toolbar.viewMode')}>
          <IconButton size="sm" label={t('files.toolbar.gridView')} active={ui.viewMode === 'grid'} onClick={() => ui.set({ viewMode: 'grid' as ViewMode })} className="size-6">
            <LayoutGrid className="size-3.5" />
          </IconButton>
          <IconButton size="sm" label={t('files.toolbar.listView')} active={ui.viewMode === 'list'} onClick={() => ui.set({ viewMode: 'list' as ViewMode })} className="size-6">
            <List className="size-3.5" />
          </IconButton>
        </div>
        </div>
      </div>
      {searchActive && <p className="-mt-1 text-[12px] text-muted">{ui.globalSearch ? t('files.toolbar.searchingAll') : t('files.toolbar.searchingIn', { folder: title })}</p>}
    </div>
  );
});

interface SelAction {
  key: string;
  label: string;
  icon: React.ReactElement<{ className?: string }>;
  onSelect: () => void;
  disabled?: boolean;
  danger?: boolean;
  title?: string;
}

/**
 * Selection toolbar. Shows every action that applies to the selection; actions that do not fit the
 * available width collapse into a "More" (⋯) menu instead of scrolling horizontally.
 */
export function SelectionBar({ items, onClear, readOnly, panel = 'main' }: { items: FileItem[]; onClear: () => void; readOnly?: boolean; panel?: PanelId }) {
  const { t } = useT();
  const write = canWrite() && !readOnly;
  const dzOpen = useBrowser((s) => s.dropzone.isOpen);
  const single = items.length === 1 ? items[0] : null;
  const locked = items.some(isItemLocked);
  const hint = protectedHint(items);
  const allStarred = items.length > 0 && items.every((i) => i.isStarred);

  const actions: SelAction[] = [
    { key: 'download', label: t('files.selection.download'), icon: <Download />, onSelect: () => fileActions.download(items) },
    { key: 'move', label: t('files.selection.moveTo'), icon: <FolderInput />, disabled: !write || !canWrite('files.move') || locked, title: hint, onSelect: () => fileActions.moveTo(items, 'move') },
    { key: 'copyTo', label: t('files.selection.copyTo'), icon: <Copy />, disabled: !canWrite('files.copy'), onSelect: () => fileActions.moveTo(items, 'copy') },
    { key: 'star', label: allStarred ? t('files.selection.unstar') : t('files.selection.star'), icon: <Star />, disabled: !canWrite('files.star'), onSelect: () => fileActions.toggleStar(items) },
    { key: 'copy', label: t('files.selection.copy'), icon: <ClipboardCopy />, onSelect: () => fileActions.copyToClipboard(items, 'copy') },
    { key: 'cut', label: t('files.selection.cut'), icon: <Scissors />, disabled: !write || !canWrite('files.move') || locked, title: hint, onSelect: () => fileActions.copyToClipboard(items, 'cut') },
    { key: 'compress', label: t('files.contextMenu.compress'), icon: <FileArchive />, disabled: !write || !canWrite('files.archive'), onSelect: () => fileActions.compress(items) },
    ...(single && single.type === 'file' && isArchive(single) ? [{ key: 'extract', label: t('files.contextMenu.extract'), icon: <PackageOpen />, disabled: !write || !canWrite('files.extract'), onSelect: () => fileActions.extract(single) }] : []),
    ...(panel !== 'dropzone'
      ? [
          { key: 'dz', label: t('files.selection.moveToDropZone'), icon: <PanelRight />, disabled: !dzOpen || !write || !canWrite('files.move') || locked, title: dzOpen ? hint : t('files.contextMenu.dropZoneClosed'), onSelect: () => fileActions.moveToDropZone(items) },
          { key: 'dzCopy', label: t('files.selection.copyToDropZone'), icon: <PanelRight />, disabled: !dzOpen || !canWrite('files.copy'), title: dzOpen ? undefined : t('files.contextMenu.dropZoneClosed'), onSelect: () => fileActions.copyToDropZone(items) },
        ]
      : []),
    { key: 'copyPath', label: items.length > 1 ? t('files.contextMenu.copyPaths') : t('files.contextMenu.copyPath'), icon: <Link2 />, onSelect: () => fileActions.copyPath(items) },
    ...(items.length > 1 ? [{ key: 'rename', label: t('files.contextMenu.renameMany', { count: items.length }), icon: <Pencil />, disabled: !write || !canWrite('files.rename') || locked, title: hint, onSelect: () => fileActions.renameMany(items) }] : []),
    ...(single
      ? [
          { key: 'rename', label: t('files.selection.rename'), icon: <Pencil />, disabled: !write || !canWrite('files.rename') || isItemLocked(single), title: protectedHint([single]), onSelect: () => fileActions.rename(single) },
          { key: 'share', label: t('files.selection.share'), icon: <Share2 />, disabled: !canWrite('files.download'), onSelect: () => fileActions.share(single) },
        ]
      : []),
    { key: 'duplicate', label: t('files.contextMenu.duplicate'), icon: <CopyPlus />, disabled: !write || !canWrite('files.copy'), onSelect: () => fileActions.duplicate(items) },
    { key: 'info', label: t('files.selection.info'), icon: <Info />, onSelect: () => fileActions.info(items) },
    // One or more folders, none of them files: a single scan over all of them (at most 20).
    ...(items.length && items.every((i) => i.type === 'folder')
      ? [{ key: 'dupes', label: t('duplicates.find'), icon: <CopyCheck />, disabled: !canWrite('files.read'), onSelect: () => fileActions.findDuplicates(items) }]
      : []),
    { key: 'trash', label: t('files.selection.delete'), icon: <Trash />, danger: true, disabled: !write || !canWrite('files.trash') || locked, title: hint, onSelect: () => fileActions.trash(items) },
    { key: 'perm', label: t('files.selection.deletePermanently'), icon: <X />, danger: true, disabled: !write || !canWrite('files.deletePermanent') || locked, title: hint, onSelect: () => fileActions.deletePermanently(items) },
  ];

  const barRef = useRef<HTMLDivElement>(null);
  const leadRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(actions.length);
  const sig = actions.map((a) => a.key + a.label).join('|');

  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const compute = () => {
      const widths = [...(measureRef.current?.children ?? [])].map((c) => (c as HTMLElement).offsetWidth + 4);
      const avail = bar.clientWidth - (leadRef.current?.offsetWidth ?? 0) - 28;
      const MORE = 32;
      let used = 0;
      let n = 0;
      for (; n < widths.length; n++) {
        const reserve = n < widths.length - 1 ? MORE : 0;
        if (used + widths[n] + reserve > avail) break;
        used += widths[n];
      }
      setFit(n);
    };
    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(bar);
    return () => ro.disconnect();
  }, [sig, items.length]);

  if (!items.length) return null;
  const shown = actions.slice(0, fit);
  const overflow = actions.slice(fit);
  const btn = (a: SelAction) => {
    const b = (
    <Button key={a.key} size="sm" variant="ghost" icon={cloneElement(a.icon, { className: 'size-3.5' })} disabled={a.disabled} onClick={a.onSelect} className={cn('shrink-0', a.danger && 'text-danger hover:text-danger')}>
      {a.label}
    </Button>
    );
    // Disabled buttons get no pointer events, so the tooltip sits on a wrapper.
    return a.disabled && a.title ? <span key={a.key} title={a.title} className="inline-flex shrink-0">{b}</span> : b;
  };

  return (
    <div ref={barRef} className="relative flex items-center gap-1 overflow-hidden border-b border-line bg-accent-soft/60 px-3 py-1.5 animate-fade md:px-4" role="toolbar" aria-label={t('files.selection.aria')}>
      <div ref={leadRef} className="flex shrink-0 items-center gap-1">
        <IconButton size="sm" label={t('files.selection.clear')} onClick={onClear}>
          <X className="size-4" />
        </IconButton>
        <span className="mr-2 text-[13px] font-medium whitespace-nowrap">{t('files.selection.count', { count: items.length })}</span>
      </div>
      <div className="flex min-w-0 flex-1 items-center gap-1">
        {shown.map(btn)}
        {overflow.length > 0 && (
          <DropdownMenu
            align="right"
            minWidth={200}
            items={overflow.map((a) => ({ key: a.key, label: a.label, icon: a.icon, disabled: a.disabled, danger: a.danger, title: a.disabled ? a.title : undefined, onSelect: a.onSelect }))}
            trigger={({ onClick, open }) => (
              <IconButton size="sm" label={t('files.selection.moreActions')} active={open} onClick={onClick} className="ml-auto">
                <Ellipsis className="size-4" />
              </IconButton>
            )}
          />
        )}
      </div>
      {/* Invisible copy used only to measure button widths. */}
      <div ref={measureRef} aria-hidden className="pointer-events-none invisible absolute top-0 left-0 flex gap-1 whitespace-nowrap">
        {actions.map((a) => btn({ ...a, onSelect: () => {} }))}
      </div>
    </div>
  );
}
