import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Minus, MoveHorizontal, Plus } from 'lucide-react';
import type { PDFDocumentProxy, PDFDocumentLoadingTask, RenderTask } from 'pdfjs-dist';
import { IconButton, LoadingState } from '../../common/ui';
import { useT } from '../../../i18n';
import { openPdf } from './pdfjs';

const MIN = 0.25;
const MAX = 5;
const GAP = 16;

/** Canvas PDF viewer (PDF.js). Default export so FilePreview can React.lazy() it into its own chunk. */
export default function PdfViewer({ url, name, onError }: { url: string; name: string; onError: () => void }) {
  const { t } = useT();
  const scroller = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  /** Unscaled size of page 1; other pages use it until they are rendered. */
  const [base, setBase] = useState<{ w: number; h: number } | null>(null);
  const [sizes, setSizes] = useState<Record<number, { w: number; h: number }>>({});
  const [scale, setScale] = useState(1);
  const [fitMode, setFitMode] = useState(true);
  const [page, setPage] = useState(1);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    let task: PDFDocumentLoadingTask | null = null;
    let cancelled = false;
    setDoc(null);
    setBase(null);
    setSizes({});
    setPage(1);
    setFitMode(true);
    openPdf(url)
      .then((tk) => {
        task = tk;
        if (cancelled) tk.destroy();
        return tk.promise;
      })
      .then(async (d) => {
        if (cancelled) return;
        const p1 = await d.getPage(1);
        const v = p1.getViewport({ scale: 1 });
        if (cancelled) return;
        setBase({ w: v.width, h: v.height });
        setDoc(d);
      })
      .catch(() => !cancelled && onErrorRef.current());
    return () => {
      cancelled = true;
      task?.destroy();
    };
  }, [url]);

  const fitWidth = useCallback(() => {
    const el = scroller.current;
    if (!el || !base) return;
    const avail = el.clientWidth - (el.clientWidth < 640 ? 16 : 48);
    setScale(Math.max(MIN, Math.min(MAX, avail / base.w)));
  }, [base]);

  useLayoutEffect(() => {
    if (fitMode) fitWidth();
  }, [fitMode, fitWidth]);

  useEffect(() => {
    if (!fitMode || !scroller.current) return;
    const ro = new ResizeObserver(() => fitWidth());
    ro.observe(scroller.current);
    return () => ro.disconnect();
  }, [fitMode, fitWidth]);

  const zoom = (f: number) => {
    setFitMode(false);
    setScale((s) => Math.max(MIN, Math.min(MAX, s * f)));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '+' || e.key === '=') zoom(1.2);
      if (e.key === '-') zoom(1 / 1.2);
      if (e.key === '0') setFitMode(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const mid = el.scrollTop + el.clientHeight / 2;
    const kids = el.querySelectorAll<HTMLElement>('[data-page]');
    for (const k of kids) {
      if (k.offsetTop + k.offsetHeight + GAP / 2 >= mid) {
        setPage(Number(k.dataset.page));
        break;
      }
    }
  };

  const reportSize = useCallback((n: number, w: number, h: number) => {
    setSizes((s) => (s[n]?.w === w && s[n]?.h === h ? s : { ...s, [n]: { w, h } }));
  }, []);

  const total = doc?.numPages ?? 0;
  const btn = 'text-white/80 hover:bg-white/10 hover:text-white';

  return (
    <div className="relative flex h-full flex-col">
      <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-auto px-2 py-4 sm:px-6" style={{ touchAction: 'pan-x pan-y pinch-zoom' }}>
        {!doc || !base ? (
          <div className="h-full text-white/70"><LoadingState label={t('files.preview.loading')} /></div>
        ) : (
          <div className="mx-auto flex w-max min-w-full flex-col items-center" style={{ gap: GAP }}>
            {Array.from({ length: total }, (_, i) => {
              const n = i + 1;
              const s = sizes[n] ?? base;
              return <PdfPage key={n} doc={doc} n={n} scale={scale} w={s.w * scale} h={s.h * scale} root={scroller} onSize={reportSize} label={t('activity.pdf.pageAria', { page: n })} />;
            })}
          </div>
        )}
      </div>
      {doc && (
        <div className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-0.5 rounded-lg border border-white/10 bg-black/70 p-1 text-white shadow-lg backdrop-blur" aria-label={name}>
          <span className="px-2 text-[12px] tabular-nums text-white/80" aria-live="polite" title={t('files.preview.pageOf', { page, total })}>
            {t('activity.pdf.pageIndicator', { page, total })}
          </span>
          <div className="mx-1 h-4 w-px bg-white/20" />
          <IconButton label={t('files.preview.zoomOut')} onClick={() => zoom(1 / 1.2)} disabled={scale <= MIN} className={btn}>
            <Minus className="size-4" />
          </IconButton>
          <span className="w-12 text-center text-[12px] tabular-nums">{Math.round(scale * 100)}%</span>
          <IconButton label={t('files.preview.zoomIn')} onClick={() => zoom(1.2)} disabled={scale >= MAX} className={btn}>
            <Plus className="size-4" />
          </IconButton>
          <div className="mx-1 h-4 w-px bg-white/20" />
          <IconButton label={t('activity.pdf.fitWidth')} active={fitMode} onClick={() => (fitMode ? fitWidth() : setFitMode(true))} className={btn}>
            <MoveHorizontal className="size-4" />
          </IconButton>
        </div>
      )}
    </div>
  );
}

function PdfPage({ doc, n, scale, w, h, root, onSize, label }: { doc: PDFDocumentProxy; n: number; scale: number; w: number; h: number; root: React.RefObject<HTMLDivElement>; onSize: (n: number, w: number, h: number) => void; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { root: root.current, rootMargin: '600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [root]);

  useEffect(() => {
    if (!visible) return;
    let task: RenderTask | null = null;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const p = await doc.getPage(n);
        if (cancelled) return;
        const v1 = p.getViewport({ scale: 1 });
        onSize(n, v1.width, v1.height);
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        // Cap the bitmap so very high zoom on phones does not exhaust canvas memory.
        const maxPixels = 16_000_000;
        let renderScale = scale * dpr;
        const px = v1.width * v1.height * renderScale * renderScale;
        if (px > maxPixels) renderScale *= Math.sqrt(maxPixels / px);
        const vp = p.getViewport({ scale: renderScale });
        const c = canvas.current;
        if (!c) return;
        const off = document.createElement('canvas');
        off.width = Math.floor(vp.width);
        off.height = Math.floor(vp.height);
        task = p.render({ canvas: off, viewport: vp });
        await task.promise;
        if (cancelled) return;
        c.width = off.width;
        c.height = off.height;
        c.getContext('2d')?.drawImage(off, 0, 0);
      } catch {
        /* cancelled or a broken page: leave the blank sheet */
      }
    }, 60);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      task?.cancel();
    };
  }, [visible, doc, n, scale, onSize]);

  return (
    <div ref={box} data-page={n} role="img" aria-label={label} className="shrink-0 overflow-hidden rounded-sm bg-white shadow-2xl" style={{ width: w, height: h }}>
      <canvas ref={canvas} className="block h-full w-full" />
    </div>
  );
}
