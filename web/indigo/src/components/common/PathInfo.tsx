import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Copy, Info } from 'lucide-react';
import { copyText } from '../../utils/format';
import { toast } from '../../stores/toastStore';
import { useT } from '../../i18n';

/**
 * An info button next to a path that may be cut short: hovering shows the whole path as a
 * tooltip, and a click or tap (touch screens have no hover) opens a small panel with the full
 * path, wrapped, and a copy button. Escape, a click elsewhere or scrolling closes it.
 */
export function PathInfo({ path, label, heading, copyLabel }: { path: string; label?: string; heading?: string; copyLabel?: string }) {
  const { t } = useT();
  const btn = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number; up: boolean } | null>(null);
  useEffect(() => {
    if (!pos) return;
    const close = (e: Event) => {
      if (e.type === 'keydown' && (e as KeyboardEvent).key !== 'Escape') return;
      if (e.type === 'pointerdown' && (e.target as HTMLElement).closest('[data-path-info]')) return;
      setPos(null);
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', close, true);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', close, true);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [pos]);
  if (!path) return null;
  const open = () => {
    const r = btn.current!.getBoundingClientRect();
    const up = r.bottom + 120 > window.innerHeight;
    setPos({ x: Math.min(Math.max(8, r.left - 8), window.innerWidth - 328), y: up ? r.top - 6 : r.bottom + 6, up });
  };
  return (
    <>
      <button
        ref={btn}
        type="button"
        title={path}
        aria-label={label ?? t('ui.pathInfo.show', { path })}
        aria-expanded={!!pos}
        data-path-info
        onClick={(e) => {
          e.stopPropagation();
          if (pos) setPos(null);
          else open();
        }}
        onDoubleClick={(e) => e.stopPropagation()}
        className="inline-flex shrink-0 items-center justify-center rounded p-0.5 align-middle text-faint hover:bg-hover hover:text-fg"
      >
        <Info className="size-3.5" />
      </button>
      {pos &&
        createPortal(
          <div
            data-path-info
            role="dialog"
            aria-label={heading ?? t('ui.pathInfo.title')}
            onClick={(e) => e.stopPropagation()}
            className="fixed z-[90] w-[320px] max-w-[calc(100vw-16px)] rounded-lg border border-line bg-surface p-2.5 text-[12.5px] text-fg shadow-xl"
            style={{ left: pos.x, top: pos.up ? undefined : pos.y, bottom: pos.up ? window.innerHeight - pos.y : undefined }}
          >
            <p className="mb-1 text-[11px] font-medium tracking-wide text-faint uppercase">{heading ?? t('ui.pathInfo.title')}</p>
            <p className="font-mono text-[12px] break-all select-text">{path}</p>
            <button
              type="button"
              onClick={async () => {
                if (await copyText(path)) toast.success(t('ui.pathInfo.copied'), path);
                setPos(null);
              }}
              className="mt-2 inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px] text-accent hover:bg-accent-soft"
            >
              <Copy className="size-3.5" /> {copyLabel ?? t('ui.pathInfo.copy')}
            </button>
          </div>,
          document.body,
        )}
    </>
  );
}
