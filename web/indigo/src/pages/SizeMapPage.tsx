/**
 * Size map: what takes up the space in a folder. The host measures the folder's direct children
 * (docs/API.md "Folder sizes"); they are drawn as a treemap, each rectangle as large as its share,
 * with the same list below. Clicking a folder goes one level deeper; a file opens in Files.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ChevronRight, FolderOpen, FolderSearch, LayoutDashboard, RefreshCw, TriangleAlert } from 'lucide-react';
import { fileService } from '../services';
import { useServiceQuery } from '../hooks/useServiceQuery';
import { errorMessage } from '../services/errors';
import { Button, EmptyState, ErrorState, LoadingState, PageHeader } from '../components/common/ui';
import { FileIcon } from '../components/files/FileIcon';
import { fileActions } from '../hooks/fileActions';
import { dialogs } from '../stores/dialogStore';
import { formatBytes, getFileKind } from '../utils/files';
import { cn, formatDate, relativeTime } from '../utils/format';
import { squarify } from '../utils/treemap';
import type { FileKind, FolderSizes, SizeEntry } from '../types';
import { useT } from '../i18n';

const LAST_KEY = 'lanova.sizeMapFolder';

/** Tile colours per kind (stronger than the icon backgrounds, so tiles read as blocks). */
const FILL: Record<FileKind, string> = {
  folder: 'bg-sky-500/30 hover:bg-sky-500/45',
  pdf: 'bg-red-500/30 hover:bg-red-500/45',
  image: 'bg-emerald-500/30 hover:bg-emerald-500/45',
  video: 'bg-fuchsia-500/30 hover:bg-fuchsia-500/45',
  audio: 'bg-orange-500/30 hover:bg-orange-500/45',
  text: 'bg-slate-500/30 hover:bg-slate-500/45',
  document: 'bg-blue-500/30 hover:bg-blue-500/45',
  spreadsheet: 'bg-green-500/30 hover:bg-green-500/45',
  presentation: 'bg-amber-500/30 hover:bg-amber-500/45',
  archive: 'bg-yellow-500/30 hover:bg-yellow-500/45',
  code: 'bg-violet-500/30 hover:bg-violet-500/45',
  unknown: 'bg-zinc-500/30 hover:bg-zinc-500/45',
};

const kindOf = (e: SizeEntry): FileKind => getFileKind({ type: e.type, name: e.name });

/**
 * Folders take turns through these colours (largest first), so neighbouring folders are told apart.
 * Hues the file kinds do not use, so a folder is never mistaken for a kind of file.
 */
const FOLDER_FILLS = [
  'bg-sky-500/30 hover:bg-sky-500/45',
  'bg-teal-500/30 hover:bg-teal-500/45',
  'bg-indigo-500/30 hover:bg-indigo-500/45',
  'bg-lime-500/30 hover:bg-lime-500/45',
  'bg-cyan-500/30 hover:bg-cyan-500/45',
];
const FOLDER_SWATCH = ['bg-sky-500/60', 'bg-teal-500/60', 'bg-indigo-500/60', 'bg-lime-500/60', 'bg-cyan-500/60'];
const SWATCH: Record<FileKind, string> = {
  folder: 'bg-sky-500/60',
  pdf: 'bg-red-500/60',
  image: 'bg-emerald-500/60',
  video: 'bg-fuchsia-500/60',
  audio: 'bg-orange-500/60',
  text: 'bg-slate-500/60',
  document: 'bg-blue-500/60',
  spreadsheet: 'bg-green-500/60',
  presentation: 'bg-amber-500/60',
  archive: 'bg-yellow-500/60',
  code: 'bg-violet-500/60',
  unknown: 'bg-zinc-500/60',
};

function useBoxSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

export default function SizeMapPage() {
  const { t } = useT();
  const [params, setParams] = useSearchParams();
  const folder = params.get('folder');
  const open = (id: string) => {
    localStorage.setItem(LAST_KEY, id);
    setParams({ folder: id });
  };
  const choose = async () => {
    const id = await dialogs.pickFolder({ title: t('pages.sizeMap.choose'), confirmLabel: t('pages.sizeMap.measure'), excludeIds: [], initialFolderId: folder ?? localStorage.getItem(LAST_KEY) });
    if (id === undefined) return;
    if (id === null) return void dialogs.alert({ title: t('pages.sizeMap.choose'), message: t('pages.sizeMap.pickInside') });
    open(id);
  };
  // Results carry the folder they belong to: another folder's map or path is never shown while the
  // new one loads (a refresh of the same folder keeps it on screen).
  const sizes = useFolderSizes(folder);
  const path = useServiceQuery(() => (folder ? fileService.getFolderPath(folder).then((data) => ({ folder, data })) : Promise.resolve(null)), [folder]);
  const map = sizes.folder === folder ? sizes.data : null;
  const crumbs = path.data?.folder === folder ? path.data.data : [];

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        actionsBelow
        title={t('pages.sizeMap.title')}
        description={t('pages.sizeMap.description')}
        icon={<LayoutDashboard className="size-4" />}
        actions={
          <>
            {folder && (
              <>
                <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} onClick={sizes.refetch} aria-label={t('pages.sizeMap.refresh')} title={t('pages.sizeMap.refresh')}>
                  <span className="max-sm:hidden">{t('pages.sizeMap.refresh')}</span>
                </Button>
                <Button size="sm" variant="ghost" icon={<FolderOpen className="size-3.5" />} onClick={() => fileActions.openFolderInMain(folder)}>
                  <span className="max-sm:hidden">{t('pages.sizeMap.openInFiles')}</span>
                </Button>
              </>
            )}
            <Button size="sm" variant={folder ? 'secondary' : 'primary'} icon={<FolderSearch className="size-3.5" />} onClick={() => void choose()}>
              {t('pages.sizeMap.choose')}
            </Button>
          </>
        }
      />
      {!folder ? (
        <EmptyState icon={<LayoutDashboard className="size-6" />} title={t('pages.sizeMap.emptyTitle')} description={t('pages.sizeMap.emptyBody')} action={<Button variant="primary" onClick={() => void choose()}>{t('pages.sizeMap.choose')}</Button>} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-4 pb-3 md:px-6">
          <nav aria-label={t('pages.sizeMap.path')} className="sticky top-0 z-10 -mx-4 flex flex-wrap items-center gap-0.5 border-b border-line bg-bg/95 px-4 py-2 text-[13px] backdrop-blur md:-mx-6 md:px-6">
            {crumbs.map((p, i, all) => (
              <span key={p.id} className="flex items-center gap-0.5">
                {i > 0 && <ChevronRight className="size-3.5 text-faint" />}
                {i === all.length - 1 ? (
                  <span className="font-medium">{p.name}</span>
                ) : (
                  <button type="button" onClick={() => open(p.id)} className="rounded px-1 text-muted hover:bg-hover hover:text-fg">
                    {p.name}
                  </button>
                )}
              </span>
            ))}
          </nav>
          {sizes.error ? (
            <ErrorState message={sizes.error} onRetry={sizes.refetch} />
          ) : map ? (
            <MapView data={map} onFolder={open} folderId={folder} checking={sizes.checking} />
          ) : (
            <Measuring key={folder} />
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The folder's size map: the host's saved measurement first when it has one (shown at once), then a
 * fresh measurement in the background that replaces it, so changes made outside Lanova show up too.
 * `refetch` measures again and keeps the current map on screen meanwhile. Leaving the folder (or the
 * page) cancels the request, which also stops the host measuring.
 */
function useFolderSizes(folder: string | null) {
  const [state, setState] = useState<{ folder: string | null; data: FolderSizes | null; checking: boolean; error: string | null }>({ folder: null, data: null, checking: false, error: null });
  const [run, setRun] = useState(0);
  const forced = useRef(false);
  useEffect(() => {
    if (!folder) return;
    const ac = new AbortController();
    const force = forced.current;
    forced.current = false;
    setState((s) => (s.folder === folder ? { ...s, checking: true, error: null } : { folder, data: null, checking: false, error: null }));
    const fail = (e: unknown) => !ac.signal.aborted && setState((s) => ({ ...s, folder, checking: false, error: errorMessage(e) }));
    void (async () => {
      try {
        const first = await fileService.getFolderSizes(folder, { cached: !force, signal: ac.signal });
        if (ac.signal.aborted) return;
        setState({ folder, data: first, checking: !!first.cached, error: null });
        if (!first.cached) return;
        const fresh = await fileService.getFolderSizes(folder, { signal: ac.signal });
        if (!ac.signal.aborted) setState({ folder, data: fresh, checking: false, error: null });
      } catch (e) {
        if (!(e instanceof DOMException && e.name === 'AbortError')) fail(e);
      }
    })();
    return () => ac.abort();
  }, [folder, run]);
  const refetch = () => {
    forced.current = true;
    setRun((n) => n + 1);
  };
  return { ...state, refetch };
}

/** "Measuring…" with the time it has taken so far, once it takes longer than a few seconds. */
function Measuring() {
  const { t } = useT();
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const id = window.setInterval(() => setSecs(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(id);
  }, []);
  const time = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  return <LoadingState label={secs < 5 ? t('pages.sizeMap.measuring') : t('pages.sizeMap.measuringFor', { time })} />;
}

function MapView({ data, onFolder, folderId, checking }: { data: FolderSizes; onFolder: (id: string) => void; folderId: string; checking: boolean }) {
  const { t } = useT();
  const [box, size] = useBoxSize();
  // Rectangles too small to see are drawn as one "smaller items" tile.
  const tiles = useMemo(() => {
    const min = data.size * 0.002;
    const big = data.items.filter((e) => e.size > 0 && e.size >= min);
    const rest = data.items.filter((e) => e.size > 0 && e.size < min);
    const other = data.otherSize + rest.reduce((s, e) => s + e.size, 0);
    const count = data.otherCount + rest.length;
    const rects = squarify([...big.map((e) => e.size), ...(other > 0 ? [other] : [])], { x: 0, y: 0, w: size.w, h: size.h });
    return { big, rects, other, count };
  }, [data, size.w, size.h]);
  // Each folder's turn in FOLDER_FILLS, and the kinds shown, by the space they take on the map.
  const { folderIdx, legend } = useMemo(() => {
    const folderIdx = new Map<string, number>();
    const bytes = new Map<FileKind, number>();
    for (const e of tiles.big) {
      const k = kindOf(e);
      if (k === 'folder') folderIdx.set(e.id, folderIdx.size);
      bytes.set(k, (bytes.get(k) ?? 0) + e.size);
    }
    return { folderIdx, legend: [...bytes.entries()].sort((x, y) => y[1] - x[1]).map(([k]) => k) };
  }, [tiles.big]);
  const pct = (n: number) => (data.size ? (n / data.size) * 100 : 0);
  const activate = (e: SizeEntry) => (e.type === 'folder' ? onFolder(e.id) : fileActions.showInFolder({ id: e.id, parentId: folderId }));

  return (
    <>
      <p className="text-[13px] text-muted">
        {t('pages.sizeMap.totals', { size: formatBytes(data.size), files: data.files, folders: data.folders })}
        {data.measuredAt && (
          <span className="ml-2 inline-flex items-center gap-1 text-faint">
            · <time dateTime={data.measuredAt} title={formatDate(data.measuredAt, true)}>{t('pages.sizeMap.savedAgo', { time: relativeTime(data.measuredAt) })}</time>
            {checking && (
              <>
                {' · '}
                <RefreshCw className="size-3 animate-spin" aria-hidden />
                {t('pages.sizeMap.checking')}
              </>
            )}
          </span>
        )}
      </p>
      {(data.partial || data.skipped > 0) && (
        <p className="flex items-center gap-1.5 text-[12.5px] text-amber-600 dark:text-amber-400" role="status">
          <TriangleAlert className="size-3.5 shrink-0" />
          {data.partial ? t('pages.sizeMap.partial') : t('pages.sizeMap.skipped', { count: data.skipped })}
        </p>
      )}
      {data.size === 0 ? (
        <EmptyState title={t('pages.sizeMap.nothing')} />
      ) : (
        <>
        <div ref={box} className="relative h-[55vh] min-h-64 w-full shrink-0 overflow-hidden rounded-lg border border-line bg-surface-2" role="group" aria-label={t('pages.sizeMap.mapLabel')}>
          {tiles.big.map((e, i) => {
            const r = tiles.rects[i];
            if (!r || r.w < 1 || r.h < 1) return null;
            const label = r.w > 64 && r.h > 34;
            return (
              <button
                key={e.id}
                type="button"
                onClick={() => activate(e)}
                title={`${e.name} · ${formatBytes(e.size)} · ${pct(e.size).toFixed(1)}%`}
                aria-label={t('pages.sizeMap.tile', { name: e.name, size: formatBytes(e.size), pct: pct(e.size).toFixed(1) })}
                className={cn('absolute flex flex-col items-start justify-start overflow-hidden rounded-[3px] p-1.5 text-left ring-1 ring-black/35 transition-colors ring-inset dark:ring-black/60 focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-accent', kindOf(e) === 'folder' ? FOLDER_FILLS[folderIdx.get(e.id)! % FOLDER_FILLS.length] : FILL[kindOf(e)])}
                style={{ left: r.x, top: r.y, width: r.w, height: r.h }}
              >
                {label && (
                  <span className="flex min-w-0 flex-col text-[12px] leading-tight">
                    <span className="flex min-w-0 items-center gap-1 font-medium">
                      <FileIcon kind={kindOf(e)} className="size-3.5" />
                      <span className="truncate">{e.name}</span>
                    </span>
                    <span className="text-muted tabular-nums">{formatBytes(e.size)}</span>
                  </span>
                )}
              </button>
            );
          })}
          {tiles.other > 0 &&
            (() => {
              const r = tiles.rects[tiles.big.length];
              if (!r || r.w < 1 || r.h < 1) return null;
              return (
                <div title={t('pages.sizeMap.others', { count: tiles.count, size: formatBytes(tiles.other) })} className="absolute overflow-hidden rounded-[3px] bg-zinc-500/15 ring-1 ring-black/35 ring-inset dark:ring-black/60 p-1.5 text-[12px] text-muted" style={{ left: r.x, top: r.y, width: r.w, height: r.h }}>
                  {r.w > 64 && r.h > 34 && t('pages.sizeMap.others', { count: tiles.count, size: formatBytes(tiles.other) })}
                </div>
              );
            })()}
        </div>
        {/* What the colours mean: only the kinds on the map, in the order of the space they take. */}
        <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-[12px] text-muted" aria-label={t('pages.sizeMap.legend')}>
          {legend.map((k) => (
            <li key={k} className="flex items-center gap-1.5">
              {k === 'folder' ? (
                <span className="flex overflow-hidden rounded-[3px]">
                  {FOLDER_SWATCH.map((c) => (
                    <span key={c} className={cn('h-3 w-1.5', c)} />
                  ))}
                </span>
              ) : (
                <span className={cn('size-3 rounded-[3px]', SWATCH[k])} />
              )}
              {t(`files.filterKinds.${k}`)}
            </li>
          ))}
          {tiles.other > 0 && (
            <li className="flex items-center gap-1.5">
              <span className="size-3 rounded-[3px] bg-zinc-500/25" />
              {t('pages.sizeMap.legendOther')}
            </li>
          )}
        </ul>
        </>
      )}
      <ul className="divide-y divide-line rounded-lg border border-line" aria-label={t('pages.sizeMap.listLabel')}>
        {data.items.map((e) => (
          <li key={e.id}>
            <button type="button" onClick={() => activate(e)} className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-hover">
              <FileIcon kind={kindOf(e)} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px]">{e.name}</span>
                <span className="mt-1 block h-1 overflow-hidden rounded-full bg-surface-2">
                  <span className="block h-full rounded-full bg-accent" style={{ width: `${pct(e.size)}%` }} />
                </span>
              </span>
              <span className="w-28 shrink-0 text-right text-[12px] text-muted tabular-nums">
                {formatBytes(e.size)} · {pct(e.size).toFixed(1)}%
                {e.type === 'folder' && <span className="block text-faint">{t('pages.sizeMap.files', { count: e.files })}</span>}
              </span>
            </button>
          </li>
        ))}
        {data.otherCount > 0 && <li className="px-3 py-2 text-[12.5px] text-muted">{t('pages.sizeMap.others', { count: data.otherCount, size: formatBytes(data.otherSize) })}</li>}
      </ul>
    </>
  );
}
