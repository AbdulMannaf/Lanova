import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Download, Ellipsis, ExternalLink, FilePen, FolderTree, Info, Maximize, Minus, Plus, RotateCw, Share2, Star, Trash2, TriangleAlert, X } from 'lucide-react';
import { DropdownMenu } from '../common/Menu';
import { buildItemMenu } from './FileContextMenu';
import { useSettings } from '../../stores/settingsStore';
import { toast } from '../../stores/toastStore';
import { errorMessage } from '../../services/errors';
import { ignoreMismatch, isMismatchIgnored } from '../../utils/typeMismatch';
import { useUi } from '../../stores/uiStore';
import { fileService, USE_MOCK_API } from '../../services';
import { useServiceQuery } from '../../hooks/useServiceQuery';
import { canWrite, fileActions } from '../../hooks/fileActions';
import { Badge, Button, IconButton, LoadingState } from '../common/ui';
import { FileIcon } from './FileIcon';
import { ArchiveContents, isListableArchive } from './ArchiveContents';
import type { FileItem, FilePreviewData, FileTypeInfo } from '../../types';
import { formatBytes, getFileKind, kindLabel, splitName, typeLabel } from '../../utils/files';
import { cn, formatDate } from '../../utils/format';
import { useT } from '../../i18n';
import { renderMarkdown } from '../../utils/highlight';
import { heicBitmap, isHeicName } from '../../utils/heic';
import { previewPlan, type PreviewPlan } from '../../utils/previewSupport';

const PdfViewer = lazy(() => import('./pdf/PdfViewer'));
const TextPreview = lazy(() => import('./code/TextPreview'));
const VideoPlayer = lazy(() => import('./VideoPlayer'));
const AudioPlayer = lazy(() => import('./AudioPlayer'));
const RichPreview = lazy(() => import('./RichPreview'));

type AsType = { extension: string; mimeType: string };

/**
 * Shown when the content's type does not match the extension (GET /files/{id}/type), unless
 * turned off in Settings or ignored for this file. Renaming is offered, never forced.
 */
function MismatchBanner({ item, info, onRenamed, asType, onPreviewAs }: { item: FileItem; info: FileTypeInfo; onRenamed: () => void; asType: AsType | null; onPreviewAs: (as: AsType | null) => void }) {
  const { t } = useT();
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const enabled = useSettings((s) => s.settings.detectTypeMismatch);
  if (!enabled || hidden || info.extensionMatches || !info.detectedExtension || isMismatchIgnored(item.id)) return null;
  const [base] = splitName(item.name);
  const suggested = `${base}.${info.detectedExtension}`;
  const as = { extension: info.detectedExtension, mimeType: info.mimeType };
  // Offered only when the content can actually be previewed as its detected type.
  const canPreviewAs = previewPlan(item, USE_MOCK_API, as).mode !== 'none';
  const rename = async () => {
    setBusy(true);
    try {
      await fileService.renameFile(item.id, suggested);
      toast.success(t('files.mismatch.renamed'), suggested);
      onRenamed();
    } catch (e) {
      toast.error(t('files.mismatch.renameFailed'), errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-amber-400/30 bg-amber-400/10 px-3 py-2 text-[12.5px] text-amber-100">
      <TriangleAlert className="size-4 shrink-0 text-amber-300" />
      <p className="min-w-0 flex-1">
        {t('files.mismatch.message', { type: info.mimeType, ext: item.extension ? `.${item.extension}` : t('files.mismatch.noExtension') })}
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button size="sm" variant="primary" loading={busy} disabled={!canWrite('files.rename')} onClick={() => void rename()}>
          {t('files.mismatch.rename', { name: suggested })}
        </Button>
        {canPreviewAs && (
          <Button size="sm" variant="outline" className="border-white/20 text-white hover:bg-white/10" aria-pressed={!!asType} onClick={() => onPreviewAs(asType ? null : as)}>
            {asType ? t('files.mismatch.previewOriginal') : t('files.mismatch.previewAs', { ext: info.detectedExtension.toUpperCase() })}
          </Button>
        )}
        <Button size="sm" variant="ghost" className="text-white/80 hover:bg-white/10 hover:text-white" onClick={() => setHidden(true)}>
          {t('files.mismatch.skip')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="text-white/80 hover:bg-white/10 hover:text-white"
          onClick={() => {
            ignoreMismatch(item.id);
            setHidden(true);
          }}
        >
          {t('files.mismatch.dontShow')}
        </Button>
      </div>
    </div>
  );
}

/** PDF.js canvas viewer; falls back to the unsupported-file card (with Download) when PDF.js cannot load the file. */
function PdfBody({ item, url }: { item: FileItem; url: string }) {
  const { t } = useT();
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [url]);
  if (failed) return <Unsupported item={item} />;
  return (
    <Suspense fallback={<div className="h-full text-white/70"><LoadingState label={t('files.preview.loading')} /></div>}>
      <PdfViewer key={url} url={url} name={item.name} onError={() => setFailed(true)} />
    </Suspense>
  );
}

function ImageViewer({ url, name }: { url: string; name: string }) {
  const { t } = useT();
  const [zoom, setZoomRaw] = useState(1);
  const [rot, setRot] = useState(0);
  // Pan offset in screen pixels from the centred position; reset whenever the photo fits again.
  const [off, setOff] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const zoomRef = useRef(1);
  const offRef = useRef({ x: 0, y: 0 });
  zoomRef.current = zoom;
  offRef.current = off;
  /** Zooms to z, keeping the point (screen coordinates; default: the centre) where it is. */
  const zoomTo = useCallback((z: number, at?: { x: number; y: number }) => {
    const next = Math.max(0.2, Math.min(8, z));
    const r = area.current?.getBoundingClientRect();
    const o = offRef.current;
    const k = next / zoomRef.current;
    const p = r && at ? { x: at.x - r.left - r.width / 2, y: at.y - r.top - r.height / 2 } : { x: 0, y: 0 };
    const o2 = next <= 1 ? { x: 0, y: 0 } : { x: p.x - (p.x - o.x) * k, y: p.y - (p.y - o.y) * k };
    zoomRef.current = next;
    offRef.current = o2;
    setZoomRaw(next);
    setOff(o2);
  }, []);
  const setZoom = (f: (z: number) => number) => zoomTo(f(zoomRef.current));
  // Pointers on the photo: one drags (when zoomed), two pinch. Double tap / double click zooms in or back.
  const pts = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ dist: number; zoom: number; mid: { x: number; y: number } } | null>(null);
  const lastTap = useRef(0);
  const lastType = useRef('mouse');
  // Where the current touch began and whether it became a pinch or a drag (then it is no tap).
  const tapStart = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    lastType.current = e.pointerType;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.current.size === 1) tapStart.current = { x: e.clientX, y: e.clientY, moved: false };
    else if (tapStart.current) tapStart.current.moved = true;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* the pointer is already gone */
    }
    if (pts.current.size === 2) {
      const [a, b] = [...pts.current.values()];
      gesture.current = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, zoom: zoomRef.current, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
    }
    setDragging(true);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const prev = pts.current.get(e.pointerId);
    if (!prev) return;
    const cur = { x: e.clientX, y: e.clientY };
    pts.current.set(e.pointerId, cur);
    const ts = tapStart.current;
    if (ts && Math.hypot(cur.x - ts.x, cur.y - ts.y) > 10) ts.moved = true;
    const g = gesture.current;
    if (pts.current.size >= 2 && g) {
      const [a, b] = [...pts.current.values()];
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      zoomTo(g.zoom * (Math.hypot(a.x - b.x, a.y - b.y) / g.dist), mid);
      // Moving both fingers also moves the photo.
      if (zoomRef.current > 1) {
        const o = { x: offRef.current.x + mid.x - g.mid.x, y: offRef.current.y + mid.y - g.mid.y };
        offRef.current = o;
        setOff(o);
      }
      g.mid = mid;
    } else if (pts.current.size === 1 && zoomRef.current > 1) {
      const o = { x: offRef.current.x + cur.x - prev.x, y: offRef.current.y + cur.y - prev.y };
      offRef.current = o;
      setOff(o);
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    if (!pts.current.has(e.pointerId)) return;
    pts.current.delete(e.pointerId);
    const tap = !pts.current.size && tapStart.current && !tapStart.current.moved;
    if (!pts.current.size) tapStart.current = null;
    if (pts.current.size < 2) gesture.current = null;
    if (!pts.current.size) setDragging(false);
    if (e.pointerType === 'touch' && tap && e.type === 'pointerup') {
      const now = Date.now();
      if (now - lastTap.current < 300) {
        lastTap.current = 0;
        zoomTo(zoomRef.current > 1 ? 1 : 2.5, { x: e.clientX, y: e.clientY });
      } else lastTap.current = now;
    }
  };
  // HEIC: shown as is where the browser can (Safari), otherwise decoded here into a JPEG.
  // HEIC: shown as is where the browser can (Safari), otherwise decoded here and drawn on a canvas
  // pixel for pixel (no JPEG step).
  const [bitmap, setBitmap] = useState<ImageBitmap | null>(null);
  const [state, setState] = useState<'ok' | 'converting' | 'failed'>('ok');
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    zoomTo(1);
    setRot(0);
    setBitmap(null);
    setState('ok');
  }, [url]);
  useEffect(() => {
    const c = canvas.current;
    if (!c || !bitmap) return;
    c.width = bitmap.width;
    c.height = bitmap.height;
    c.getContext('2d')?.drawImage(bitmap, 0, 0);
  }, [bitmap]);
  const onImgError = () => {
    if (!isHeicName(name)) return setState('failed');
    setState('converting');
    heicBitmap(url).then(
      (b) => {
        setBitmap(b);
        setState('ok');
      },
      () => setState('failed'),
    );
  };
  const look = { className: cn('max-h-full max-w-full rounded shadow-2xl select-none', !dragging && 'transition-transform duration-150'), style: { transform: `translate(${off.x}px, ${off.y}px) scale(${zoom}) rotate(${rot}deg)` } };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '+' || e.key === '=') setZoom((z) => Math.min(6, z * 1.25));
      if (e.key === '-') setZoom((z) => Math.max(0.2, z / 1.25));
      if (e.key === '0') zoomTo(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The wheel zooms towards the pointer. A native listener, because React's wheel listener is passive.
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomTo(zoomRef.current * Math.exp(-Math.max(-100, Math.min(100, e.deltaY)) * 0.0025), { x: e.clientX, y: e.clientY });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomTo]);
  return (
    <div className="relative flex h-full flex-col">
      <div
        ref={area}
        // Zoomed in, a swipe moves the photo instead of going to the next file.
        data-noswipe={zoom !== 1 || undefined}
        className={cn('flex min-h-0 flex-1 touch-none items-center justify-center overflow-hidden p-4', zoom > 1 && (dragging ? 'cursor-grabbing' : 'cursor-grab'))}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={(e) => lastType.current !== 'touch' && zoomTo(zoomRef.current > 1 ? 1 : 2.5, { x: e.clientX, y: e.clientY })}
      >
        {state === 'converting' ? (
          <div className="text-white/70">
            <LoadingState label={t('files.preview.convertingHeic')} />
          </div>
        ) : state === 'failed' ? (
          <p className="flex items-center gap-2 text-white/70">
            <TriangleAlert className="size-4 shrink-0 text-warning" /> {t(isHeicName(name) ? 'files.preview.heicFailed' : 'files.preview.imageFailed')}
          </p>
        ) : bitmap ? (
          <canvas ref={canvas} role="img" aria-label={name} {...look} />
        ) : (
          <img key={url} src={url} alt={name} draggable={false} onError={onImgError} {...look} />
        )}
      </div>
      <div className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-0.5 rounded-lg border border-white/10 bg-black/70 p-1 text-white shadow-lg backdrop-blur">
        <IconButton label={t('files.preview.zoomOut')} onClick={() => setZoom((z) => Math.max(0.2, z / 1.25))} className="text-white/80 hover:bg-white/10 hover:text-white">
          <Minus className="size-4" />
        </IconButton>
        <button className="w-14 text-center text-[12px] tabular-nums" onClick={() => zoomTo(1)} title={t('files.preview.resetZoom')}>
          {Math.round(zoom * 100)}%
        </button>
        <IconButton label={t('files.preview.zoomIn')} onClick={() => setZoom((z) => Math.min(6, z * 1.25))} className="text-white/80 hover:bg-white/10 hover:text-white">
          <Plus className="size-4" />
        </IconButton>
        <div className="mx-1 h-4 w-px bg-white/20" />
        <IconButton label={t('files.preview.fit')} onClick={() => zoomTo(1)} className="text-white/80 hover:bg-white/10 hover:text-white">
          <Maximize className="size-4" />
        </IconButton>
        <IconButton label={t('files.preview.rotate')} onClick={() => setRot((r) => r + 90)} className="text-white/80 hover:bg-white/10 hover:text-white">
          <RotateCw className="size-4" />
        </IconButton>
      </div>
    </div>
  );
}

function Pages({ pages, kind, name }: { pages: string[]; kind: string; name: string }) {
  const { t } = useT();
  const [page, setPage] = useState(0);
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center justify-center gap-2 border-b border-white/10 py-1.5 text-[12px] text-white/70">
        <IconButton size="sm" label={t('files.preview.prevPage')} disabled={page === 0} onClick={() => setPage(page - 1)} className="text-white/70 hover:bg-white/10">
          <ChevronLeft className="size-4" />
        </IconButton>
        {t('files.preview.pageOf', { page: page + 1, total: pages.length })}
        <IconButton size="sm" label={t('files.preview.nextPage')} disabled={page === pages.length - 1} onClick={() => setPage(page + 1)} className="text-white/70 hover:bg-white/10">
          <ChevronRight className="size-4" />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-4 md:p-8">
        <article className="prose-mock mx-auto aspect-[1/1.414] w-full max-w-[640px] rounded-sm bg-white p-8 text-[13.5px] text-zinc-800 shadow-2xl md:p-12">
          <div className="mb-6 flex items-center justify-between border-b border-zinc-200 pb-2 text-[10.5px] tracking-wider text-zinc-400 uppercase">
            <span>{name}</span>
            <span>{t('files.preview.mockRender', { kind: kind === 'pdf' ? 'PDF' : kindLabel('document') })}</span>
          </div>
          <div dangerouslySetInnerHTML={{ __html: renderMarkdown(pages[page]) }} />
        </article>
      </div>
    </div>
  );
}

function Body({ item, data, nav }: { item: FileItem; data: FilePreviewData; nav?: { prev: () => void; next: () => void } }) {
  const { t } = useT();
  const ext = item.extension ?? '';
  switch (data.kind) {
    case 'image':
      return data.url ? <ImageViewer url={data.url} name={item.name} /> : null;
    case 'video':
      return data.url ? (
        <Suspense fallback={<div className="h-full text-white/70"><LoadingState /></div>}>
          <VideoPlayer key={data.url} src={data.url} name={item.name} fileId={item.id} />
        </Suspense>
      ) : (
        <div className="flex h-full items-center justify-center p-4">
          <p className="text-white/70">{t('files.preview.noVideo')}</p>
        </div>
      );
    case 'audio':
      return (
        <Suspense fallback={<div className="h-full text-white/70"><LoadingState /></div>}>
          <AudioPlayer key={data.url} src={data.url ?? ''} item={item} onPrev={nav?.prev} onNext={nav?.next} />
        </Suspense>
      );
    case 'pdf':
      if (data.url && !data.simulated) return <PdfBody item={item} url={data.url} />;
      if (data.url) return <iframe title={item.name} src={data.url} className="h-full w-full bg-white" />;
      return data.pages ? <Pages pages={data.pages} kind={data.kind} name={item.name} /> : null;
    case 'document':
    case 'presentation':
      if (data.url) return <iframe title={item.name} src={data.url} className="h-full w-full bg-white" />;
      return data.pages ? <Pages pages={data.pages} kind={data.kind} name={item.name} /> : null;
    case 'spreadsheet':
      return (
        <div className="h-full overflow-auto p-4">
          <table className="mx-auto min-w-[560px] border-collapse rounded bg-white text-[12.5px] text-zinc-800 shadow-2xl">
            <thead>
              <tr>
                <th className="w-10 border border-zinc-200 bg-zinc-100 px-2 py-1 text-zinc-400" />
                {data.rows![0].map((_, i) => (
                  <th key={i} className="border border-zinc-200 bg-zinc-100 px-3 py-1 font-medium text-zinc-500">{String.fromCharCode(65 + i)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows!.map((r, i) => (
                <tr key={i} className={i === 0 ? 'font-semibold' : ''}>
                  <td className="border border-zinc-200 bg-zinc-50 px-2 py-1 text-center text-zinc-400">{i + 1}</td>
                  {r.map((c, j) => (
                    <td key={j} className={cn('border border-zinc-200 px-3 py-1', /^[$\d-]/.test(c) && i > 0 && 'text-right tabular-nums')}>{c}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'code':
    case 'text':
      // CodeMirror (syntax highlighting, line numbers, search) and rendered Markdown, lazy-loaded.
      return (
        <Suspense fallback={<div className="h-full text-white/70"><LoadingState /></div>}>
          <TextPreview name={item.name} ext={ext} text={data.text ?? ''} kind={data.kind} />
        </Suspense>
      );
    default:
      return null;
  }
}


function Unsupported({ item, reason = 'type' }: { item: FileItem; reason?: Exclude<PreviewPlan, { mode: 'service' | 'rich' }>['reason'] | 'failed' }) {
  const { t } = useT();
  // Archives can show their files and folders without being extracted (not from Trash).
  const listable = isListableArchive(item) && !item.isTrashed;
  const [showContents, setShowContents] = useState(false);
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 overflow-auto p-6">
      <div className="w-full max-w-sm shrink-0 rounded-xl border border-line bg-surface p-6 text-center">
        <div className="mx-auto mb-3 flex size-16 items-center justify-center rounded-xl bg-surface-2">
          <FileIcon item={item} className="size-8" />
        </div>
        <p className="font-medium break-words">{item.name}</p>
        <p className="mt-1 text-[12.5px] text-muted">{typeLabel(item)} · {formatBytes(item.size)}</p>
        <p className="mt-1 text-[12px] text-faint">{t('files.preview.modified', { date: formatDate(item.modifiedAt, true) })}</p>
        <p className="mt-4 text-[12.5px] text-muted">{reason === 'type' ? t('files.preview.unsupported') : t(`files.preview.why.${reason}`)}</p>
        <Button variant="primary" className="mt-4" icon={<Download className="size-3.5" />} onClick={() => fileActions.download([item])}>
          {USE_MOCK_API ? t('files.preview.downloadSimulated') : t('common.actions.download')}
        </Button>
        {listable && (
          <>
            <p className="mt-4 text-[12px] text-faint">{t('files.archive.hint')}</p>
            <Button className="mt-2" icon={<FolderTree className="size-3.5" />} aria-expanded={showContents} onClick={() => setShowContents((v) => !v)}>
              {showContents ? t('files.archive.hide') : t('files.archive.show')}
            </Button>
          </>
        )}
      </div>
      {listable && showContents && (
        <section aria-label={t('files.archive.title')} className="flex max-h-[60vh] w-full max-w-3xl min-h-0 flex-col rounded-xl border border-line bg-surface p-4 text-fg">
          <h2 className="mb-2 text-[13px] font-semibold">{t('files.archive.title')}</h2>
          <ArchiveContents item={item} />
        </section>
      )}
    </div>
  );
}

export function FilePreview() {
  const { t } = useT();
  const preview = useUi((s) => s.preview)!;
  const set = useUi((s) => s.set);
  const { item: initial, siblings: allSiblings, source } = preview;
  const [current, setCurrent] = useState(initial);
  useEffect(() => setCurrent(initial), [initial]);
  // Files deleted from the preview leave the Previous/Next list.
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const siblings = useMemo(() => allSiblings.filter((s) => !removed.has(s.id)), [allSiblings, removed]);
  const live = useServiceQuery(() => (current.isTrashed ? Promise.resolve(current) : fileService.getFileById(current.id)), [current.id], ['files']).data ?? current;
  // Content previewed as its detected type (it does not match the extension), without renaming.
  const [asType, setAsType] = useState<AsType | null>(null);
  useEffect(() => setAsType(null), [current.id]);
  const contentUrl = fileService.getContentUrl(current);
  // Checked before loading: this browser and device can show it, or the "no preview" card appears.
  const plan = previewPlan(current, USE_MOCK_API, asType ?? undefined, !!contentUrl);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [current.id, asType]);
  const onFail = useCallback(() => setFailed(true), []);
  const viewItem = asType ? { ...current, extension: asType.extension, mimeType: asType.mimeType } : current;
  const data = useServiceQuery(() => (plan.mode === 'service' ? fileService.getPreview(current.id, asType ? plan.kind : undefined) : Promise.resolve(null)), [current.id, plan.mode, asType?.extension]);
  // Trashed files are only looked at: no type check, editing, starring or sharing.
  const trashed = !!current.isTrashed;
  const typeInfo = useServiceQuery(() => (trashed ? Promise.resolve(undefined) : fileService.getFileType(current.id)), [current.id, trashed]).data;
  const navigable = useMemo(() => siblings.filter((s) => s.type === 'file'), [siblings]);
  const idx = navigable.findIndex((s) => s.id === current.id);
  // The open file is in the URL (?preview=<id>), so the browser's Back button closes the preview.
  const routerNav = useNavigate();
  const location = useLocation();
  const urlPreview = new URLSearchParams(location.search).get('preview');
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const pushed = useRef(false); // this preview added the history entry
  const withPreview = (id: string | null) => {
    const p = new URLSearchParams(location.search);
    if (id) p.set('preview', id);
    else p.delete('preview');
    return { pathname: location.pathname, search: p.toString() };
  };
  const inUrl = useRef(false); // the URL has shown this preview at some point
  useEffect(() => {
    if (urlPreview === current.id) {
      inUrl.current = true;
      return;
    }
    if (urlPreview === null && inUrl.current) return; // Back: closing (below)
    routerNav(withPreview(current.id), { replace: inUrl.current });
    pushed.current ||= !inUrl.current;
    inUrl.current = true; // a second run (React dev mode) replaces instead of adding another entry
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current.id, urlPreview]);
  // Back: the URL showed a preview and no longer does. (Not on the first render, where the
  // URL has not caught up with the preview yet.)
  const lastUrl = useRef(urlPreview);
  useEffect(() => {
    if (lastUrl.current !== null && urlPreview === null) set({ preview: null });
    lastUrl.current = urlPreview;
  }, [urlPreview, set]);
  const close = useCallback(() => {
    if (pushed.current && urlPreview) routerNav(-1);
    else {
      if (urlPreview) routerNav(withPreview(null), { replace: true });
      set({ preview: null });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routerNav, set, urlPreview]);
  const focusOnce = useCallback((el: HTMLDivElement | null) => el?.focus(), []);
  const go = useCallback((d: number) => {
    if (idx === -1 || navigable.length < 2) return;
    setCurrent(navigable[(idx + d + navigable.length) % navigable.length]);
  }, [idx, navigable]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
      if (e.key === 'ArrowRight') go(1);
      if (e.key === 'ArrowLeft') go(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close, go]);

  /** After a delete: show the next file of the list, or close when it was the last one. */
  const dropCurrent = () => {
    const rest = navigable.filter((s) => s.id !== current.id);
    setRemoved((r) => new Set(r).add(current.id));
    if (!rest.length) return close();
    setCurrent(rest[Math.min(Math.max(idx, 0), rest.length - 1)]);
  };
  const removeToTrash = async () => {
    if (await fileActions.trash([live])) dropCurrent();
  };
  const removeForever = async () => {
    if (await fileActions.deletePermanently([current])) dropCurrent();
  };
  // The file's full menu, minus the entries that would open this same preview again.
  const menuItems = useMemo(() => buildItemMenu({ item: live, selection: [live], panel: 'main', siblings: navigable }).filter((m) => m.key !== 'open' && m.key !== 'preview'), [live, navigable]);

  const kind = getFileKind(current);
  const loadingLabel = kind === 'video' ? t('files.preview.generatingClip') : t('files.preview.loading');

  return createPortal(
    <div ref={focusOnce} tabIndex={-1} className="fixed inset-0 z-[75] flex flex-col bg-zinc-950/95 text-white outline-none animate-fade" role="dialog" aria-modal="true" aria-label={t('files.preview.aria', { name: current.name })}>
      {/* Phones: the name gets its own full-width row and the buttons wrap below it. */}
      <header className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-white/10 px-3 py-1.5 sm:h-12 sm:flex-nowrap sm:py-0">
        <div className="flex min-w-0 flex-1 items-center gap-2 max-sm:basis-full">
          <FileIcon item={current} className="size-4 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-medium" title={current.name}>{current.name}</p>
            <p className="truncate text-[11.5px] text-white/50">
              {formatBytes(current.size)} · {typeLabel(current)} · {formatDate(current.modifiedAt, true)}
              {navigable.length > 1 && idx !== -1 && ` · ${t('files.preview.position', { index: idx + 1, total: navigable.length })}`}
            </p>
          </div>
          {/* Phones: Close stays at the top right, next to the name. */}
          <IconButton label={t('files.preview.closeEsc')} onClick={close} className="shrink-0 text-white/70 hover:bg-white/10 hover:text-white sm:hidden">
            <X className="size-4" />
          </IconButton>
        </div>
        {current.extension && <Badge className="border-white/10 bg-white/10 font-mono text-white/80 uppercase max-sm:hidden">.{current.extension}</Badge>}
        {data.data?.simulated && <Badge tone="warning" className="max-sm:hidden">{t('files.preview.mock')}</Badge>}
        {trashed && <Badge tone="warning">{t('files.preview.inTrash')}</Badge>}
        {!trashed && (
        <IconButton label={live.isStarred ? t('files.preview.unstar') : t('files.preview.star')} onClick={() => fileActions.toggleStar([live])} className="text-white/70 hover:bg-white/10 hover:text-white max-sm:hidden">
          <Star className={cn('size-4', live.isStarred && 'fill-amber-400 text-amber-400')} />
        </IconButton>
        )}
        {!trashed && (
        <IconButton label={t('files.preview.share')} onClick={() => fileActions.share(live)} className="text-white/70 hover:bg-white/10 hover:text-white max-sm:hidden">
          <Share2 className="size-4" />
        </IconButton>
        )}
        <IconButton label={t('files.preview.info')} onClick={() => fileActions.info(live)} hidden={trashed} className="text-white/70 hover:bg-white/10 hover:text-white">
          <Info className="size-4" />
        </IconButton>
        {data.data?.kind === 'pdf' && data.data.url && (
          <IconButton label={t('activity.pdf.openInNewTab')} onClick={() => window.open(data.data!.url, '_blank', 'noopener')} className="text-white/70 hover:bg-white/10 hover:text-white">
            <ExternalLink className="size-4" />
          </IconButton>
        )}
        {typeInfo?.editable && (
          <Button size="sm" icon={<FilePen className="size-3.5" />} onClick={() => fileActions.edit(live)} className="border-white/15 bg-white/10 text-white hover:bg-white/20">
            {t('files.contextMenu.edit')}
          </Button>
        )}
        {!trashed && (
        <IconButton label={t('common.actions.download')} onClick={() => fileActions.download([live])} className="text-white/70 hover:bg-white/10 hover:text-white">
          <Download className="size-4" />
        </IconButton>
        )}
        {source === 'duplicates' && !trashed && (
          <IconButton label={t('files.preview.delete')} disabled={!canWrite('files.trash')} onClick={() => void removeToTrash()} className="text-white/70 hover:bg-red-500/20 hover:text-red-300">
            <Trash2 className="size-4" />
          </IconButton>
        )}
        {source === 'trash' && trashed && (
          <IconButton label={t('files.preview.deletePermanently')} disabled={!canWrite('files.deletePermanent')} onClick={() => void removeForever()} className="text-white/70 hover:bg-red-500/20 hover:text-red-300">
            <Trash2 className="size-4" />
          </IconButton>
        )}
        {!trashed && (
          <DropdownMenu
            align="right"
            minWidth={220}
            items={menuItems}
            trigger={({ onClick, open }) => (
              <IconButton label={t('files.preview.moreActions')} active={open} onClick={onClick} className="text-white/70 hover:bg-white/10 hover:text-white">
                <Ellipsis className="size-4" />
              </IconButton>
            )}
          />
        )}
        {navigable.length > 1 && idx !== -1 && (
          <div className="flex items-center max-sm:ml-auto" role="group" aria-label={t('files.preview.navigation')}>
            <IconButton label={t('files.preview.prevFile')} onClick={() => go(-1)} className="text-white/70 hover:bg-white/10 hover:text-white">
              <ChevronLeft className="size-4" />
            </IconButton>
            <span className="min-w-[3.5rem] text-center text-[12px] text-white/60 tabular-nums">{t('files.preview.counter', { index: idx + 1, total: navigable.length })}</span>
            <IconButton label={t('files.preview.nextFile')} onClick={() => go(1)} className="text-white/70 hover:bg-white/10 hover:text-white">
              <ChevronRight className="size-4" />
            </IconButton>
          </div>
        )}
        <div className="mx-1 h-5 w-px bg-white/15 max-sm:hidden" />
        <IconButton label={t('files.preview.closeEsc')} onClick={close} className="text-white/70 hover:bg-white/10 hover:text-white max-sm:hidden">
          <X className="size-4" />
        </IconButton>
      </header>
      {typeInfo && <MismatchBanner key={current.id} item={live} info={typeInfo} onRenamed={close} asType={asType} onPreviewAs={setAsType} />}
      <div
        className="relative min-h-0 flex-1"
        onTouchStart={(e) => (swipe.current = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null)}
        onTouchEnd={(e) => {
          const s0 = swipe.current;
          swipe.current = null;
          if (!s0 || e.touches.length || (e.target as HTMLElement).closest('input, [role=slider], .cm-editor, [data-noswipe]')) return;
          const dx = e.changedTouches[0].clientX - s0.x;
          const dy = e.changedTouches[0].clientY - s0.y;
          if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? 1 : -1);
        }}
      >
        {plan.mode === 'none' ? (
          <Unsupported item={current} reason={plan.reason} />
        ) : failed || data.error ? (
          <Unsupported item={current} reason="failed" />
        ) : plan.mode === 'rich' ? (
          <Suspense fallback={<div className="h-full text-white/70"><LoadingState label={loadingLabel} /></div>}>
            <RichPreview key={`${current.id}:${asType?.extension ?? ''}`} format={plan.format} url={contentUrl!} image={(src) => <ImageViewer url={src} name={current.name} />} onError={onFail} />
          </Suspense>
        ) : data.loading || !data.data ? (
          <div className="h-full text-white/70"><LoadingState label={loadingLabel} /></div>
        ) : (
          <Body item={viewItem} data={data.data} nav={navigable.length > 1 && idx !== -1 ? { prev: () => go(-1), next: () => go(1) } : undefined} />
        )}
        {navigable.length > 1 && (
          <>
            <button aria-label={t('files.preview.prevFile')} onClick={() => go(-1)} className="absolute top-1/2 left-3 flex size-10 max-sm:hidden -translate-y-1/2 items-center justify-center rounded-full bg-black/50 text-white/80 backdrop-blur transition hover:bg-black/70 hover:text-white">
              <ChevronLeft className="size-5" />
            </button>
            <button aria-label={t('files.preview.nextFile')} onClick={() => go(1)} className="absolute top-1/2 right-3 flex size-10 max-sm:hidden -translate-y-1/2 items-center justify-center rounded-full bg-black/50 text-white/80 backdrop-blur transition hover:bg-black/70 hover:text-white">
              <ChevronRight className="size-5" />
            </button>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
