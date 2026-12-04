import { useState } from 'react';
import { useBrowser } from '../../stores/browserStore';
import { useUi } from '../../stores/uiStore';
import { DropZoneBrowser } from './DropZoneBrowser';
import { cn } from '../../utils/format';
import { useT } from '../../i18n';

const MIN = 260;
const MAX = 720;

/**
 * Right-side (desktop) or bottom (mobile/tablet) container for the Drop Zone.
 * Stays mounted while hidden so its navigation state and scroll are preserved.
 */
export function DropZonePanel({ mobile }: { mobile: boolean }) {
  const { t } = useT();
  const dz = useBrowser((s) => s.dropzone);
  const setDropZone = useBrowser((s) => s.setDropZone);
  const dragging = useUi((s) => s.dragging);
  const [resizing, setResizing] = useState(false);
  const open = dz.isOpen;
  const dragFromMain = dragging?.source === 'main';

  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    setResizing(true);
    const startX = e.clientX;
    const startW = dz.width;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const w = Math.max(MIN, Math.min(Math.min(MAX, window.innerWidth * 0.6), startW + (startX - ev.clientX)));
      setDropZone({ width: Math.round(w) });
    };
    const up = () => {
      setResizing(false);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };

  if (mobile) {
    const h = dz.mobileSize === 'collapsed' ? 44 : dz.mobileSize === 'expanded' ? '62vh' : '34vh';
    return (
      <section
        aria-label={t('dropzone.title')}
        aria-hidden={!open}
        className={cn('shrink-0 overflow-hidden border-t bg-surface shadow-[0_-8px_24px_-12px_rgba(0,0,0,0.35)] transition-[height,border-color] duration-200', dragFromMain ? 'border-accent' : 'border-line')}
        style={{ height: open ? h : 0 }}
      >
        {open && <DropZoneBrowser mobile />}
      </section>
    );
  }

  return (
    <section
      aria-label={t('dropzone.title')}
      aria-hidden={!open}
      className={cn('relative shrink-0 overflow-hidden bg-surface', !resizing && 'transition-[width] duration-200 ease-out')}
      style={{ width: open ? dz.width : 0 }}
    >
      {open && (
        <>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t('dropzone.resize')}
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') setDropZone({ width: Math.min(MAX, dz.width + 24) });
              if (e.key === 'ArrowRight') setDropZone({ width: Math.max(MIN, dz.width - 24) });
            }}
            onPointerDown={startResize}
            onDoubleClick={() => setDropZone({ width: 360 })}
            className={cn('group absolute inset-y-0 left-0 z-20 w-1.5 -translate-x-0.5 cursor-col-resize', 'after:absolute after:inset-y-0 after:left-0.5 after:w-px after:transition-colors', dragFromMain ? 'after:bg-accent' : 'after:bg-line hover:after:bg-accent focus-visible:after:bg-accent')}
          />
          <div className="h-full pl-px" style={{ width: dz.width }}>
            <DropZoneBrowser mobile={false} />
          </div>
        </>
      )}
    </section>
  );
}
