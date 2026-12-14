import { useEffect, useMemo, useRef, useState } from 'react';
import { AutoLoadMore } from '../components/common/AutoLoadMore';
import { useSearchParams } from 'react-router-dom';
import { ArrowDownWideNarrow, CheckCheck, FolderTree, ChevronDown, SlidersHorizontal, CopyCheck, FolderCheck, FolderX, Ellipsis, Eye, GalleryHorizontal, FolderPlus, FolderSymlink, Globe, HardDrive, Images, LayoutGrid, List, Pause, Play, Search, Trash, TriangleAlert, X } from 'lucide-react';
import { duplicateService, fileService } from '../services';
import { useServiceQuery } from '../hooks/useServiceQuery';
import { canWrite, fileActions } from '../hooks/fileActions';
import { controlScan, isScanActive, openScan, removeScan, scanDetail, scanFolderName, startScan, useDuplicates } from '../stores/duplicateStore';
import { dialogs } from '../stores/dialogStore';
import { useCan } from '../stores/authStore';
import { useUi } from '../stores/uiStore';
import { MinSizeInput, saveMinSize, savedMinSize } from '../components/files/MinSizeInput';
import { Badge, Button, Card, EmptyState, ErrorState, IconButton, LoadingState, PageHeader, Progress, Switch } from '../components/common/ui';
import { Thumbnail } from '../components/files/FileIcon';
import { PathInfo } from '../components/common/PathInfo';
import { useWithHostLocations } from '../hooks/useHostPaths';
import { DropdownMenu } from '../components/common/Menu';
import { buildItemMenu } from '../components/files/FileContextMenu';
import { isItemLocked } from '../utils/permissions';
import { formatBytes, typeLabel } from '../utils/files';
import { cn, formatDate, relativeTime } from '../utils/format';
import { t as tr, useT } from '../i18n';
import type { DuplicateGroup, DuplicateItem, DuplicateMode, DuplicateScan, EmptyKind } from '../types';

/** Groups rendered at first; more are added on request so huge results stay responsive. */
const PAGE = 40;
const MAX_FOLDERS = 20;
const VIEW_KEY = 'lanova.duplicatesView';

type Purpose = 'duplicates' | 'empty' | 'large';
const PURPOSE_KEYS: Record<Purpose, string> = { duplicates: 'duplicates', empty: 'duplicates.emptyItems', large: 'duplicates.largeItems' };

const locked = (i: DuplicateItem) => isItemLocked(i) || !!i.readOnly;

/** Chooses one or more folders or drives (or everything) and starts a scan. */
function NewScan({ purpose }: { purpose: Purpose }) {
  const { t } = useT();
  const can = useCan();
  const [folders, setFolders] = useState<{ id: string; name: string }[]>([]);
  const [mode, setMode] = useState<DuplicateMode>(purpose === 'duplicates' ? 'exact' : purpose);
  const [initialMin] = useState(savedMinSize);
  const [minSize, setMinSize] = useState<number | null>(initialMin);
  const [empty, setEmpty] = useState<EmptyKind[]>(['files', 'folders']);
  const [busy, setBusy] = useState(false);

  const add = async () => {
    const id = await dialogs.pickFolder({ title: tr('duplicates.new.pickTitle'), confirmLabel: tr('duplicates.new.pickConfirm'), excludeIds: [], initialFolderId: null });
    if (id === undefined) return; // cancelled
    if (id === null) return setFolders([]); // Home = every location
    if (folders.some((f) => f.id === id) || folders.length >= MAX_FOLDERS) return;
    let name = '';
    try {
      name = (await fileService.getFileById(id)).name;
    } catch {
      return;
    }
    setFolders((f) => [...f, { id, name }]);
  };
  const start = async () => {
    setBusy(true);
    if (mode === 'large' && minSize) saveMinSize(minSize);
    await startScan(folders.length ? folders.map((f) => f.id) : null, mode, mode === 'empty' ? empty : undefined, mode === 'large' ? (minSize ?? undefined) : undefined);
    setBusy(false);
    setFolders([]);
  };

  return (
    <Card className="p-4">
      <h2 className="text-[14px] font-semibold">{t('duplicates.new.title')}</h2>
      <p className="mt-0.5 text-[12.5px] text-muted">{t(purpose === 'duplicates' ? 'duplicates.new.hint' : `${PURPOSE_KEYS[purpose]}.newHint`)}</p>
      <ul className="mt-3 flex flex-wrap gap-2" aria-label={t('duplicates.new.chosen')}>
        {!folders.length && (
          <li className="flex h-8 items-center gap-1.5 rounded-md border border-line bg-surface-2 px-2.5 text-[12.5px]">
            <Globe className="size-3.5 text-accent" /> {t('duplicates.allLocations')}
          </li>
        )}
        {folders.map((f) => (
          <li key={f.id} className="flex h-8 max-w-full items-center gap-1.5 rounded-md border border-line bg-surface-2 pr-1 pl-2.5 text-[12.5px]">
            <HardDrive className="size-3.5 shrink-0 text-accent" />
            <span className="truncate" title={f.name}>{f.name}</span>
            <IconButton size="sm" label={t('duplicates.new.removeFolder', { name: f.name })} onClick={() => setFolders(folders.filter((x) => x.id !== f.id))} className="size-6">
              <X className="size-3.5" />
            </IconButton>
          </li>
        ))}
        <li>
          <Button size="sm" variant="outline" icon={<FolderPlus className="size-3.5" />} disabled={folders.length >= MAX_FOLDERS} onClick={() => void add()} className="h-8">
            {t('duplicates.new.add')}
          </Button>
        </li>
      </ul>
      <div className={cn('mt-3 grid gap-2 sm:grid-cols-2', purpose !== 'duplicates' && 'hidden')} role="radiogroup" aria-label={t('duplicates.dialog.title')}>
        {(['exact', 'visual'] as const).map((m) => (
          <label key={m} className={cn('flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 transition-colors', mode === m ? 'border-accent bg-accent-soft' : 'border-line hover:bg-hover')}>
            <input type="radio" name="new-scan-mode" checked={mode === m} onChange={() => setMode(m)} className="mt-0.5 accent-[var(--c-accent)]" />
            <span className="min-w-0">
              <span className="block text-[13px] font-medium">{t(`duplicates.mode.${m}.name`)}</span>
              <span className="block text-[12px] text-muted">{t(`duplicates.mode.${m}.description`)}</span>
            </span>
          </label>
        ))}
      </div>
      {mode === 'empty' && (
        <fieldset className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
          <legend className="sr-only">{t('duplicates.new.emptyWhat')}</legend>
          <span className="text-[12.5px] text-muted" aria-hidden>{t('duplicates.new.emptyWhat')}</span>
          {(['files', 'folders'] as const).map((k) => (
            <label key={k} className="flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={empty.includes(k)}
                onChange={(e) => setEmpty(e.target.checked ? [...empty, k] : empty.filter((x) => x !== k))}
                className="size-4 accent-[var(--c-accent)]"
              />
              {t(k === 'files' ? 'duplicates.new.emptyFiles' : 'duplicates.new.emptyFolders')}
            </label>
          ))}
        </fieldset>
      )}
      {mode === 'large' && (
        <div className="mt-3">
          <label htmlFor="large-min-size" className="mb-1.5 block text-[12.5px] font-medium text-muted">{t('duplicates.largeItems.minSize')}</label>
          <MinSizeInput id="large-min-size" initial={initialMin} onChange={setMinSize} />
          {!minSize && <p className="mt-1.5 text-[12px] text-danger">{t('duplicates.largeItems.minSizeRange')}</p>}
        </div>
      )}
      <div className="mt-3 flex justify-end">
        <Button variant="primary" icon={<Search className="size-3.5" />} loading={busy} disabled={!can('files.read') || (mode === 'empty' && !empty.length) || (mode === 'large' && !minSize)} onClick={() => void start()}>
          {folders.length > 1 ? t('duplicates.new.startMany', { count: folders.length }) : t('duplicates.dialog.start')}
        </Button>
      </div>
    </Card>
  );
}

function ScanList({ scans, activeId }: { scans: DuplicateScan[]; activeId: string | null }) {
  const { t } = useT();
  const tasks = useUi((s) => s.transfers);
  return (
    <Card className="overflow-hidden">
      <ul className="max-h-64 divide-y divide-line overflow-auto" aria-label={t('duplicates.scans')}>
        {scans.map((s) => {
          const task = tasks.find((x) => x.scanId === s.id);
          return (
            <li key={s.id} className={cn('flex items-center gap-2 px-3 py-2.5', s.id === activeId && 'bg-accent-soft')}>
              <button type="button" onClick={() => openScan(s.id)} aria-current={s.id === activeId || undefined} className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md text-left">
                {s.mode === 'visual' ? <Images className="size-4 shrink-0 text-accent" /> : s.mode === 'empty' ? <FolderX className="size-4 shrink-0 text-accent" /> : s.mode === 'large' ? <ArrowDownWideNarrow className="size-4 shrink-0 text-accent" /> : <CopyCheck className="size-4 shrink-0 text-accent" />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium" title={(s.folderNames ?? []).join(', ')}>{scanFolderName(s)}</span>
                  <span className="block truncate text-[12px] text-muted">
                    {t(`duplicates.mode.${s.mode}.name`)} · {scanDetail(s)} · {relativeTime(s.startedAt)}
                  </span>
                  {isScanActive(s) && <Progress value={task?.loaded ?? 0} className="mt-1 h-1" tone={s.status === 'paused' ? 'warning' : 'accent'} />}
                </span>
              </button>
              {(s.status === 'running' || s.status === 'queued') && (
                <IconButton size="sm" label={t('layout.tasks.pause')} onClick={() => void controlScan(s.id, 'pause')}>
                  <Pause className="size-3.5" />
                </IconButton>
              )}
              {s.status === 'paused' && (
                <IconButton size="sm" label={t('layout.tasks.resume')} onClick={() => void controlScan(s.id, 'resume')}>
                  <Play className="size-3.5" />
                </IconButton>
              )}
              <IconButton size="sm" label={isScanActive(s) ? t('layout.tasks.cancel') : t('duplicates.remove')} onClick={() => void (isScanActive(s) ? controlScan(s.id, 'cancel') : removeScan(s.id))}>
                <X className="size-3.5" />
              </IconButton>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

interface ItemProps {
  item: DuplicateItem;
  best: boolean;
  visual: boolean;
  checked: boolean;
  onToggle: () => void;
  siblings: DuplicateItem[];
}

function Badges({ item, best, visual, siblings }: Omit<ItemProps, 'checked' | 'onToggle'>) {
  const { t } = useT();
  if (best) return <Badge tone="success">{visual ? t('duplicates.best') : t('duplicates.oldest')}</Badge>;
  if (!visual) return null;
  return item.exactSet !== null && item.exactSet === siblings[0].exactSet ? <Badge tone="accent">{t('duplicates.identical')}</Badge> : <Badge tone="warning">{t('duplicates.similar', { pct: item.similarity })}</Badge>;
}

function Actions({ item, siblings }: { item: DuplicateItem; siblings: DuplicateItem[] }) {
  const { t } = useT();
  return (
    <>
      {/* Everything the file browser offers for this file: open, download, rename, info, trash… */}
      <DropdownMenu
        align="right"
        minWidth={220}
        items={buildItemMenu({ item, selection: [item], panel: 'main', siblings })}
        trigger={({ onClick, open }) => (
          <IconButton size="sm" label={t('duplicates.moreActions', { name: item.name })} active={open} onClick={onClick}>
            <Ellipsis className="size-3.5" />
          </IconButton>
        )}
      />
      {/* Opens the folder that contains this copy and highlights it there. */}
      <IconButton size="sm" label={t('duplicates.showInFolder', { location: item.location || t('actions.home') })} onClick={() => fileActions.showInFolder(item)}>
        <FolderSymlink className="size-3.5" />
      </IconButton>
      <IconButton size="sm" label={t('duplicates.preview', { name: item.name })} onClick={() => look(item, siblings)}>
        <Eye className="size-3.5" />
      </IconButton>
    </>
  );
}

/** Preview a file, or open a folder (empty-folder results). */
const look = (item: DuplicateItem, siblings: DuplicateItem[]) =>
  item.type === 'folder' ? fileActions.openItem(item, 'main') : fileActions.preview(item, siblings.filter((s) => s.type === 'file'), 'duplicates');

const sizeLine = (item: DuplicateItem) => item.type === 'folder' ? typeLabel(item) : `${typeLabel(item)} · ${formatBytes(item.size)}${item.width && item.height ? ` · ${item.width} × ${item.height}` : ''}`;

function ItemRow(p: ItemProps) {
  const { t } = useT();
  const { item, visual, checked, onToggle, siblings } = p;
  return (
    <li className={cn('flex items-center gap-2 px-2 py-2 sm:gap-3 sm:px-3', checked && 'bg-danger-soft')}>
      <input type="checkbox" checked={checked} disabled={locked(item)} onChange={onToggle} aria-label={t('duplicates.select', { name: item.name, location: item.location ?? '' })} className="size-4 shrink-0 accent-[var(--c-accent)]" />
      <button type="button" onClick={() => look(item, siblings)} aria-label={t('duplicates.preview', { name: item.name })} className={cn('shrink-0 overflow-hidden rounded-md border border-line', visual ? 'size-12 sm:size-16' : 'size-10')}>
        <Thumbnail item={item} size={96} className="size-full" iconClass="size-5" />
      </button>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 truncate text-[13px] font-medium" title={item.name}>{item.name}</span>
          <Badges {...p} />
        </p>
        <p className="flex min-w-0 items-center gap-0.5 text-[12px] text-muted">
          <span className="truncate" title={item.location}>{item.location || t('actions.home')}</span>
          <PathInfo path={item.location ?? ''} />
        </p>
        <p className="truncate text-[11.5px] text-faint tabular-nums">
          {sizeLine(item)} · {formatDate(item.modifiedAt, true)}
        </p>
      </div>
      {/* Stacked on narrow screens so the name and location keep their width. */}
      <div className="flex shrink-0 flex-col sm:flex-row sm:items-center">
        <Actions item={item} siblings={siblings} />
      </div>
    </li>
  );
}

function ItemTile(p: ItemProps) {
  const { t } = useT();
  const { item, checked, onToggle, siblings } = p;
  return (
    <li className={cn('flex min-w-0 flex-col overflow-hidden rounded-lg border bg-surface', checked ? 'border-danger ring-1 ring-danger' : 'border-line')}>
      <div className="relative aspect-[4/3] bg-surface-2">
        <button type="button" onClick={() => look(item, siblings)} aria-label={t('duplicates.preview', { name: item.name })} className="block size-full">
          <Thumbnail item={item} className="size-full" iconClass="size-10" />
        </button>
        <input type="checkbox" checked={checked} disabled={locked(item)} onChange={onToggle} aria-label={t('duplicates.select', { name: item.name, location: item.location ?? '' })} className="absolute top-2 left-2 size-4 accent-[var(--c-accent)]" />
        <span className="absolute top-2 right-2">
          <Badges {...p} />
        </span>
      </div>
      <div className="min-w-0 px-2.5 pt-2">
        <p className="truncate text-[13px] font-medium" title={item.name}>{item.name}</p>
        <p className="flex min-w-0 items-center gap-0.5 text-[11.5px] text-muted">
          <span className="truncate" title={item.location}>{item.location || t('actions.home')}</span>
          <PathInfo path={item.location ?? ''} />
        </p>
        <p className="truncate text-[11.5px] text-faint tabular-nums">{sizeLine(item)}</p>
      </div>
      <div className="mt-auto flex justify-end px-1 pb-1">
        <Actions item={item} siblings={siblings} />
      </div>
    </li>
  );
}

/** Select or unselect every file of a group (locked files excepted). */
function GroupCheckbox({ group, sel, setSel }: { group: DuplicateGroup; sel: Set<string>; setSel: (s: Set<string>) => void }) {
  const { t } = useT();
  const ref = useRef<HTMLInputElement>(null);
  const ids = group.items.filter((i) => !locked(i)).map((i) => i.id);
  const n = ids.filter((id) => sel.has(id)).length;
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = n > 0 && n < ids.length;
  }, [n, ids.length]);
  return (
    <input
      ref={ref}
      type="checkbox"
      disabled={!ids.length}
      checked={ids.length > 0 && n === ids.length}
      onChange={(e) => {
        const next = new Set(sel);
        ids.forEach((id) => (e.target.checked ? next.add(id) : next.delete(id)));
        setSel(next);
      }}
      aria-label={t('duplicates.selectGroup', { name: group.items[0].name })}
      title={t('duplicates.selectGroup', { name: group.items[0].name })}
      className="size-4 shrink-0 accent-[var(--c-accent)]"
    />
  );
}

/**
 * Length of the leading folders every path shares (up to and excluding the separator before the
 * part that differs), so a list can show "…/Photos/2024" instead of repeating the same start.
 * Each path keeps at least its last folder. 0 when there is nothing worth cutting.
 */
function commonFolderPrefix(paths: string[]): number {
  if (paths.length < 2) return 0;
  const parts = paths.map((p) => p.split(/(?=[\\/])/));
  let n = 0;
  while (parts.every((p) => n < p.length - 1 && p[n] === parts[0][n])) n++;
  const len = parts[0].slice(0, n).join('').length;
  return len > 1 ? len : 0;
}

function Results({ scan }: { scan: DuplicateScan }) {
  const { t } = useT();
  // Re-checked by the host after every change, so deleted files leave the list.
  const q = useServiceQuery(() => duplicateService.getScan(scan.id), [scan.id, scan.status], ['files']);
  const rawGroups = useMemo(() => q.data?.groups ?? [], [q.data]);
  // Locations as real host paths (C:\Users\me\Photos) rather than with the volume's name.
  const located = useWithHostLocations(useMemo(() => rawGroups.flatMap((g) => g.items), [rawGroups]));
  const groups = useMemo(() => {
    const byId = new Map(located.map((i) => [i.id, i]));
    return rawGroups.map((g) => ({ ...g, items: g.items.map((i) => byId.get(i.id) ?? i) }));
  }, [rawGroups, located]);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [byFolderOpen, setByFolderOpen] = useState(false);
  // Select by folder group: one panel open at a time.
  const [byGroupOpen, setByGroupOpen] = useState(false);
  // Select by folder leaves one copy of a group unselected when every copy is in the chosen folders.
  const [keepOne, setKeepOne] = useState(true);
  // Show every group, or only those with at least one file selected.
  const [onlySelected, setOnlySelected] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const byFolderRef = useRef<HTMLDivElement>(null);
  // Bring the folder list into view when it opens, below the sticky toolbar rather than under it.
  useEffect(() => {
    const el = byFolderRef.current;
    if (!(byFolderOpen || byGroupOpen) || !el) return;
    el.style.scrollMarginTop = `${(toolbarRef.current?.offsetHeight ?? 0) + 8}px`;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [byFolderOpen, byGroupOpen]);
  const [limit, setLimit] = useState(PAGE);
  const visual = scan.mode === 'visual';
  const emptyMode = scan.mode === 'empty';
  const largeMode = scan.mode === 'large';
  // Lists of single items (empty or large), not groups of copies: nothing to keep or compare.
  const listMode = emptyMode || largeMode;
  const [view, setView] = useState<'list' | 'grid'>(() => (localStorage.getItem(VIEW_KEY) as 'list' | 'grid' | null) ?? (visual ? 'grid' : 'list'));
  const chooseView = (v: 'list' | 'grid') => {
    setView(v);
    localStorage.setItem(VIEW_KEY, v);
  };
  const selected = useMemo(() => groups.flatMap((g) => g.items).filter((i) => sel.has(i.id)), [groups, sel]);
  const free = selected.reduce((n, i) => n + i.size, 0);

  if (q.error && !q.data) return <ErrorState message={q.error} onRetry={q.refetch} />;
  if (!q.data) return <LoadingState />;
  if (!groups.length) return <EmptyState icon={<CheckCheck className="size-5" />} title={t('duplicates.noneTitle')} description={t(scan.groupCount ? 'duplicates.allHandled' : `duplicates.noneHint.${scan.mode}`)} />;

  const toggle = (id: string) => {
    const n = new Set(sel);
    n.has(id) ? n.delete(id) : n.add(id);
    setSel(n);
  };
  /** Everything but the first item; only for byte-identical files, similar ones need a look each. */
  const extras = (g: DuplicateGroup) => g.items.slice(1).filter((i) => !locked(i)).map((i) => i.id);
  const exact = groups.filter((g) => g.kind === 'exact');
  // Folders that hold duplicates, with the files in each; choosing a folder selects its files.
  const byFolder = (() => {
    const m = new Map<string, { key: string; location: string; ids: string[] }>();
    for (const g of groups)
      for (const i of g.items) {
        if (locked(i)) continue;
        const key = i.parentId ?? 'root';
        const e = m.get(key) ?? { key, location: i.location || t('actions.home'), ids: [] };
        e.ids.push(i.id);
        m.set(key, e);
      }
    const list = [...m.values()].sort((a, b) => b.ids.length - a.ids.length || a.location.localeCompare(b.location));
    const cut = commonFolderPrefix(list.map((f) => f.location));
    return list.map((f) => ({ ...f, short: cut ? `…${f.location.slice(cut)}` : f.location }));
  })();
  // Folder groups: duplicate groups whose copies lie in exactly the same folders. Ticking a folder
  // of a folder group selects its copies in those groups only, not elsewhere in that folder.
  const byGroup = (() => {
    if (listMode) return [];
    const m = new Map<string, { key: string; groups: number; free: number; folders: Map<string, { key: string; location: string; ids: string[] }> }>();
    for (const g of groups) {
      const items = g.items.filter((i) => !locked(i));
      if (!items.length) continue;
      const key = [...new Set(items.map((i) => i.parentId ?? 'root'))].sort().join('|');
      const e = m.get(key) ?? { key, groups: 0, free: 0, folders: new Map() };
      e.groups++;
      e.free += g.items.slice(1).reduce((n, i) => n + i.size, 0);
      for (const i of items) {
        const fk = i.parentId ?? 'root';
        const f = e.folders.get(fk) ?? { key: fk, location: i.location || t('actions.home'), ids: [] };
        f.ids.push(i.id);
        e.folders.set(fk, f);
      }
      m.set(key, e);
    }
    const list = [...m.values()].sort((a, b) => b.groups - a.groups || b.free - a.free);
    const cut = commonFolderPrefix(list.flatMap((e) => [...e.folders.values()].map((f) => f.location)));
    return list.map((e) => ({ ...e, folders: [...e.folders.values()].sort((a, b) => a.location.localeCompare(b.location)).map((f) => ({ ...f, short: cut ? `…${f.location.slice(cut)}` : f.location })) }));
  })();
  const folderState = (ids: string[]) => (ids.every((id) => sel.has(id)) ? 'all' : ids.some((id) => sel.has(id)) ? 'some' : 'none');
  const toggleFolder = (ids: string[]) => {
    const removeAll = () => {
      const n = new Set(sel);
      ids.forEach((id) => n.delete(id));
      setSel(n);
    };
    if (folderState(ids) === 'all') return removeAll();
    const n = new Set(sel);
    ids.forEach((id) => n.add(id));
    if (keepOne && !listMode) {
      const chosen = new Set(ids);
      for (const g of groups)
        if (g.items.every((i) => n.has(i.id))) {
          const keep = g.items.find((i) => chosen.has(i.id));
          if (keep) n.delete(keep.id);
        }
    }
    // Nothing more to add (the rest is kept on purpose): the click clears the folder instead.
    if (n.size === sel.size && [...n].every((id) => sel.has(id))) return removeAll();
    setSel(n);
  };
  /** Guards against selecting every copy of a file when all its copies are in the chosen folders. */
  const keepOneSwitch = (
    <div className={cn('mb-2 flex items-start gap-3 rounded-md border border-line px-3 py-2', listMode && 'hidden')}>
      <span className="min-w-0 flex-1">
        <span className="block text-[12.5px] font-medium">{t('duplicates.byFolder.keepOne')}</span>
        <span className="block text-[12px] text-muted">{t('duplicates.byFolder.keepOneHint')}</span>
      </span>
      <Switch checked={keepOne} onChange={setKeepOne} label={t('duplicates.byFolder.keepOne')} />
    </div>
  );
  const shown = onlySelected ? groups.filter((g) => g.items.some((i) => sel.has(i.id))) : groups;

  const remove = async () => {
    // Removing every copy of a duplicate asks first; empty files and folders have no copies to keep.
    const whole = listMode ? [] : groups.filter((g) => g.items.every((i) => sel.has(i.id)));
    if (
      whole.length &&
      !(await dialogs.confirm({
        title: tr('duplicates.wholeGroup.title'),
        message: tr('duplicates.wholeGroup.message', { count: whole.length }),
        confirmLabel: tr('duplicates.wholeGroup.confirm'),
        danger: true,
        detail: whole.slice(0, 8).map((g) => g.items[0].name),
      }))
    )
      return;
    await fileActions.trash(selected);
    setSel(new Set());
  };

  return (
    <>
      {scan.truncated && (
        <p className="flex items-start gap-2 rounded-md border border-line bg-surface px-3 py-2 text-[12.5px] text-muted">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" /> {t('duplicates.truncated')}
        </p>
      )}
      {emptyMode && (
        <p className="flex items-start gap-2 rounded-md border border-line bg-surface px-3 py-2 text-[12.5px] text-muted">
          <FolderX className="mt-0.5 size-3.5 shrink-0 text-accent" /> {t('duplicates.emptyHint')}
        </p>
      )}
      {largeMode && (
        <p className="flex items-start gap-2 rounded-md border border-line bg-surface px-3 py-2 text-[12.5px] text-muted">
          <ArrowDownWideNarrow className="mt-0.5 size-3.5 shrink-0 text-accent" /> {t('duplicates.largeHint', { size: formatBytes(scan.minSize ?? 0) })}
        </p>
      )}
      {visual && (
        <p className="flex items-start gap-2 rounded-md border border-line bg-surface px-3 py-2 text-[12.5px] text-muted">
          <Images className="mt-0.5 size-3.5 shrink-0 text-accent" /> {t('duplicates.visualNote')}
        </p>
      )}
      {/* Phones: selection status (with Clear) / selection tools / Move to Trash and the view toggle.
          Wider screens: one row, the view toggle at the far right. */}
      <div ref={toolbarRef} className="sticky top-0 z-10 flex min-w-0 flex-col gap-2 rounded-lg border border-line bg-elevated px-3 py-2 shadow-sm sm:flex-row sm:flex-wrap sm:items-center" role="toolbar" aria-label={t('duplicates.actions')}>
        <div className="flex min-w-0 items-center gap-2 sm:mr-auto">
          <span className="min-w-0 flex-1 text-[13px] font-medium">{selected.length ? t('duplicates.selected', { count: selected.length, size: formatBytes(free) }) : t('duplicates.reviewHint')}</span>
          {selected.length > 0 && (
            <Button size="sm" variant="ghost" icon={<X className="size-3.5" />} onClick={() => setSel(new Set())} className="shrink-0">
              {t('duplicates.clearSelection')}
            </Button>
          )}
        </div>
          {/* Phones: the selection tools fold away behind one button so the results stay visible. */}
          <button type="button" aria-expanded={toolsOpen} onClick={() => setToolsOpen((v) => !v)} className="flex h-8 items-center gap-1.5 rounded-md border border-line px-2.5 text-[12.5px] font-medium text-muted hover:bg-hover sm:hidden">
            <SlidersHorizontal className="size-3.5" />
            <span className="mr-auto">{t('duplicates.selectionTools')}</span>
            <ChevronDown className={cn('size-3.5 transition-transform', toolsOpen && 'rotate-180')} />
          </button>
          <div className={cn('flex flex-wrap items-center gap-2', !toolsOpen && 'max-sm:hidden')}>
            {exact.length > 0 && (
              <Button size="sm" icon={<CheckCheck className="size-3.5" />} onClick={() => setSel(new Set([...sel, ...exact.flatMap(extras)]))}>
                {t('duplicates.selectExtras')}
              </Button>
            )}
            {byFolder.length > 1 && (
              <Button size="sm" icon={<FolderCheck className="size-3.5" />} aria-expanded={byFolderOpen} onClick={() => (setByFolderOpen((v) => !v), setByGroupOpen(false))}>
                {t('duplicates.byFolder.button')}
              </Button>
            )}
            {byGroup.length > 0 && (
              <Button size="sm" icon={<FolderTree className="size-3.5" />} aria-expanded={byGroupOpen} onClick={() => (setByGroupOpen((v) => !v), setByFolderOpen(false))}>
                {t('duplicates.byGroup.button')}
              </Button>
            )}
            <div className="flex items-center rounded-md border border-line p-0.5 text-[12px]" role="group" aria-label={t('duplicates.show.label')}>
              {([false, true] as const).map((v) => (
                <button key={String(v)} type="button" aria-pressed={onlySelected === v} onClick={() => setOnlySelected(v)} className={cn('h-6 rounded px-2 text-muted hover:text-fg', onlySelected === v && 'bg-accent-soft text-accent')}>
                  {t(v ? 'duplicates.show.selected' : 'duplicates.show.all')}
                </button>
              ))}
            </div>
          </div>
        <div className="flex items-center justify-between gap-2 sm:ml-auto">
          <Button size="sm" variant="danger" icon={<Trash className="size-3.5" />} disabled={!selected.length || !canWrite('files.trash')} onClick={() => void remove()}>
            {t('duplicates.trash')}
          </Button>
          <div className="flex items-center rounded-md border border-line p-0.5" role="group" aria-label={t('pages.common.viewMode')}>
            <IconButton size="sm" label={t('pages.common.gridView')} active={view === 'grid'} onClick={() => chooseView('grid')} className="size-6">
              <LayoutGrid className="size-3.5" />
            </IconButton>
            <IconButton size="sm" label={t('pages.common.listView')} active={view === 'list'} onClick={() => chooseView('list')} className="size-6">
              <List className="size-3.5" />
            </IconButton>
          </div>
        </div>
      </div>
      {byFolderOpen && byFolder.length > 1 && (
        <div ref={byFolderRef} className="min-w-0">
        <Card className="p-3">
          <div className="mb-2 flex items-center gap-2">
            <p className="mr-auto text-[13px] font-medium">{t('duplicates.byFolder.title')}</p>
            <IconButton size="sm" label={t('common.actions.close')} onClick={() => setByFolderOpen(false)} className="size-6">
              <X className="size-3.5" />
            </IconButton>
          </div>
          <p className="mb-2 text-[12px] text-muted">{t('duplicates.byFolder.hint')}</p>
          {keepOneSwitch}
          <ul className="grid max-h-72 grid-cols-[minmax(0,1fr)] gap-0.5 overflow-x-hidden overflow-y-auto">
            {byFolder.map((f) => {
              const st = folderState(f.ids);
              return (
                <li key={f.key}>
                  <label className="flex min-h-9 min-w-0 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] hover:bg-hover">
                    <input
                      type="checkbox"
                      checked={st === 'all'}
                      ref={(el) => {
                        if (el) el.indeterminate = st === 'some';
                      }}
                      onChange={() => toggleFolder(f.ids)}
                      className="size-4 shrink-0 accent-[var(--c-accent)]"
                    />
                    <span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]" title={f.location}>{f.short}</span>
                    <PathInfo path={f.location} />
                    <span className="shrink-0 text-[12px] text-muted tabular-nums">{t('duplicates.byFolder.count', { count: f.ids.length })}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        </Card>
        </div>
      )}
      {byGroupOpen && byGroup.length > 0 && (
        <div ref={byFolderRef} className="min-w-0">
          <Card className="p-3">
            <div className="mb-2 flex items-center gap-2">
              <p className="mr-auto text-[13px] font-medium">{t('duplicates.byGroup.title')}</p>
              <IconButton size="sm" label={t('common.actions.close')} onClick={() => setByGroupOpen(false)} className="size-6">
                <X className="size-3.5" />
              </IconButton>
            </div>
            <p className="mb-2 text-[12px] text-muted">{t('duplicates.byGroup.hint')}</p>
            {keepOneSwitch}
            <ul className="grid max-h-96 grid-cols-[minmax(0,1fr)] gap-2 overflow-x-hidden overflow-y-auto">
              {byGroup.map((e) => (
                <li key={e.key} className="min-w-0 rounded-md border border-line p-2">
                  <p className="mb-1 flex flex-wrap items-center gap-x-2 px-1 text-[12px] text-muted tabular-nums">
                    <span className="font-medium text-fg">{e.folders.length > 1 ? t('duplicates.byGroup.folders', { count: e.folders.length }) : t('duplicates.byGroup.oneFolder')}</span>
                    <span>{t('duplicates.byGroup.groups', { count: e.groups })}</span>
                    <span>{t('duplicates.reclaim', { size: formatBytes(e.free) })}</span>
                  </p>
                  {e.folders.map((f) => {
                    const st = folderState(f.ids);
                    return (
                      <label key={f.key} className="flex min-h-9 min-w-0 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] hover:bg-hover">
                        <input
                          type="checkbox"
                          checked={st === 'all'}
                          ref={(el) => {
                            if (el) el.indeterminate = st === 'some';
                          }}
                          onChange={() => toggleFolder(f.ids)}
                          className="size-4 shrink-0 accent-[var(--c-accent)]"
                        />
                        <span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]" title={f.location}>{f.short}</span>
                        <PathInfo path={f.location} />
                        <span className="shrink-0 text-[12px] text-muted tabular-nums">{t('duplicates.byFolder.count', { count: f.ids.length })}</span>
                      </label>
                    );
                  })}
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}
      {onlySelected && !shown.length && <p className="py-6 text-center text-[13px] text-muted">{t('duplicates.show.none')}</p>}
      {shown.slice(0, limit).map((g) => (
        <Card key={g.id} className="overflow-hidden">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-surface-2 px-2 py-2 sm:px-3">
            <GroupCheckbox group={g} sel={sel} setSel={setSel} />
            <Badge tone={g.kind === 'exact' || listMode ? 'accent' : 'warning'}>{t(`duplicates.kind.${g.kind}`)}</Badge>
            <span className={cn('text-[12.5px] font-medium', listMode && 'mr-auto')}>{t(g.kind === 'emptyFolder' ? 'duplicates.folders' : 'duplicates.files', { count: g.items.length })}</span>
            {!listMode && <span className="mr-auto text-[12px] text-muted tabular-nums">{t('duplicates.reclaim', { size: formatBytes(g.items.slice(1).reduce((n, i) => n + i.size, 0)) })}</span>}
            {!listMode && <Button size="sm" variant="ghost" icon={<GalleryHorizontal className="size-3.5" />} onClick={() => fileActions.preview(g.items[0], g.items, 'duplicates')} title={t('duplicates.previewGroupHint')}>
              {t('duplicates.previewGroup')}
            </Button>}
            {g.kind === 'exact' && extras(g).length > 0 && (
              <Button size="sm" variant="ghost" onClick={() => setSel(new Set([...sel, ...extras(g)]))}>
                {t('duplicates.keepFirst')}
              </Button>
            )}
          </div>
          {view === 'list' ? (
            <ul className="divide-y divide-line">
              {g.items.map((i, n) => (
                <ItemRow key={i.id} item={i} best={n === 0 && !listMode} visual={visual} checked={sel.has(i.id)} onToggle={() => toggle(i.id)} siblings={g.items} />
              ))}
            </ul>
          ) : (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2 p-2 sm:grid-cols-[repeat(auto-fill,minmax(190px,1fr))]">
              {g.items.map((i, n) => (
                <ItemTile key={i.id} item={i} best={n === 0 && !listMode} visual={visual} checked={sel.has(i.id)} onToggle={() => toggle(i.id)} siblings={g.items} />
              ))}
            </ul>
          )}
        </Card>
      ))}
      {shown.length > limit && <AutoLoadMore onMore={() => setLimit((l) => l + PAGE)} label={t('duplicates.more', { count: shown.length - limit })} />}
    </>
  );
}

/** Duplicate scans of the signed-in user: start new ones and review their results. */
/** Duplicate files, or (purpose `empty`) empty files and folders: the same scans, kept on separate pages. */
export default function DuplicatesPage({ purpose = 'duplicates' }: { purpose?: Purpose }) {
  const { t } = useT();
  const { scans: all, loaded } = useDuplicates();
  const scans = all.filter((s) => (s.mode === 'empty' ? 'empty' : s.mode === 'large' ? 'large' : 'duplicates') === purpose);
  const Icon = purpose === 'empty' ? FolderX : purpose === 'large' ? ArrowDownWideNarrow : CopyCheck;
  const k = PURPOSE_KEYS[purpose];
  const [params] = useSearchParams();
  const wanted = params.get('scan');
  const scan = scans.find((s) => s.id === wanted) ?? (wanted ? undefined : scans[0]);
  useEffect(() => {
    document.querySelector('main')?.scrollTo({ top: 0 });
  }, [scan?.id]);

  return (
    <div className="pb-8">
      <PageHeader icon={<Icon className="size-4" />} title={t(`${k}.title`)} description={t(`${k}.description`)} />
      <div className="grid gap-3 p-4 md:p-6">
        <NewScan purpose={purpose} />
        {!loaded ? (
          <LoadingState />
        ) : !scans.length ? (
          <EmptyState icon={<Icon className="size-5" />} title={t(`${k}.emptyTitle`)} description={t(`${k}.emptyHint`)} />
        ) : (
          <>
            <ScanList scans={scans} activeId={scan?.id ?? null} />
            {!scan ? (
              <EmptyState title={t('duplicates.gone')} />
            ) : scan.status === 'done' ? (
              <Results key={scan.id} scan={scan} />
            ) : (
              <EmptyState icon={<Icon className="size-5" />} title={scanDetail(scan)} description={isScanActive(scan) ? t('duplicates.runningHint') : undefined} />
            )}
          </>
        )}
      </div>
    </div>
  );
}
