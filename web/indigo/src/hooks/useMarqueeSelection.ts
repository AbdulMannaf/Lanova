/**
 * Rubber-band selection, like desktop file managers: press on empty space in a file panel and drag
 * to draw a rectangle; every item it touches is selected. Ctrl/⌘ (or Shift) adds to the current
 * selection. The panel scrolls when the pointer nears its top or bottom edge.
 *
 * Touch: a long-press on empty space starts the same rectangle (the device vibrates where it can);
 * dragging then selects, adding to an existing selection, and the panel does not scroll meanwhile.
 * A quick swipe still scrolls, and a long-press on an item keeps its own meaning (select / drag to move).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useBrowser } from '../stores/browserStore';
import type { PanelId } from '../types';

export interface MarqueeRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const THRESHOLD = 5;
const EDGE = 36;
const LONG_PRESS_MS = 420;
const TOUCH_SLOP = 10;

export function useMarqueeSelection(rootRef: React.RefObject<HTMLDivElement | null>, panel: PanelId) {
  const [rect, setRect] = useState<MarqueeRect | null>(null);
  const drag = useRef<{ x: number; y: number; px: number; py: number; base: string[]; active: boolean; frame: number } | null>(null);
  /** The click that ends a drag must not clear the new selection. */
  const justDragged = useRef(false);

  const update = useCallback(() => {
    const root = rootRef.current;
    const d = drag.current;
    if (!root || !d) return;
    const box = root.getBoundingClientRect();
    // Content coordinates (include scrolling) so the rectangle stays anchored while the panel scrolls.
    const cx = d.px - box.left + root.scrollLeft;
    const cy = d.py - box.top + root.scrollTop;
    const r = { left: Math.min(d.x, cx), top: Math.min(d.y, cy), width: Math.abs(cx - d.x), height: Math.abs(cy - d.y) };
    if (!d.active && r.width < THRESHOLD && r.height < THRESHOLD) return;
    d.active = true;
    setRect(r);
    const hit: string[] = [];
    root.querySelectorAll<HTMLElement>('[data-item-id]').forEach((el) => {
      const b = el.getBoundingClientRect();
      const ix = b.left - box.left + root.scrollLeft;
      const iy = b.top - box.top + root.scrollTop;
      if (ix < r.left + r.width && ix + b.width > r.left && iy < r.top + r.height && iy + b.height > r.top) hit.push(el.dataset.itemId!);
    });
    const ids = [...new Set([...d.base, ...hit])];
    useBrowser.getState().setSelection(panel, ids, hit[hit.length - 1] ?? null);
  }, [panel, rootRef]);

  const pending = useRef<{ timer: number; x: number; y: number } | null>(null);
  const blockScroll = useRef<((e: TouchEvent) => void) | null>(null);

  const stop = useCallback(() => {
    if (pending.current) window.clearTimeout(pending.current.timer);
    pending.current = null;
    if (blockScroll.current) document.removeEventListener('touchmove', blockScroll.current);
    blockScroll.current = null;
    const d = drag.current;
    if (!d) return;
    cancelAnimationFrame(d.frame);
    justDragged.current = d.active;
    drag.current = null;
    setRect(null);
  }, []);

  // Scrolls while the pointer is held near an edge, then re-measures.
  const tick = useCallback(() => {
    const root = rootRef.current;
    const d = drag.current;
    if (!root || !d) return;
    const box = root.getBoundingClientRect();
    const dy = d.py < box.top + EDGE ? -(box.top + EDGE - d.py) : d.py > box.bottom - EDGE ? d.py - (box.bottom - EDGE) : 0;
    if (d.active && dy) {
      root.scrollTop += Math.max(-24, Math.min(24, dy / 2));
      update();
    }
    d.frame = requestAnimationFrame(tick);
  }, [rootRef, update]);

  useEffect(() => {
    const move = (e: PointerEvent) => {
      const p = pending.current;
      // Touch before the long-press fired: moving means scrolling, not selecting.
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > TOUCH_SLOP) stop();
      const d = drag.current;
      if (!d) return;
      d.px = e.clientX;
      d.py = e.clientY;
      update();
    };
    const up = () => stop();
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    window.addEventListener('blur', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      window.removeEventListener('blur', up);
      stop();
    };
  }, [stop, update]);

  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      const root = rootRef.current;
      if (!root || (e.pointerType === 'mouse' && e.button !== 0)) return;
      const touch = e.pointerType !== 'mouse';
      const target = e.target as HTMLElement;
      // Items start drag and drop; controls keep their own behaviour; the scrollbar must keep working.
      if (target.closest('[data-item-id], button, a, input, select, textarea, [role=separator], [role=columnheader], thead')) return;
      const box = root.getBoundingClientRect();
      if (e.clientX > box.left + root.clientWidth || e.clientY > box.top + root.clientHeight) return; // scrollbar
      const begin = (x: number, y: number, additive: boolean) => {
        const st = useBrowser.getState()[panel];
        drag.current = {
          x: x - box.left + root.scrollLeft,
          y: y - box.top + root.scrollTop,
          px: x,
          py: y,
          base: additive ? st.selectedIds : [],
          active: false,
          frame: 0,
        };
        drag.current.frame = requestAnimationFrame(tick);
      };
      if (touch) {
        stop();
        const x = e.clientX;
        const y = e.clientY;
        pending.current = {
          x,
          y,
          timer: window.setTimeout(() => {
            pending.current = null;
            navigator.vibrate?.(12);
            // Keep the finger from scrolling the panel while it draws the rectangle.
            blockScroll.current = (ev: TouchEvent) => ev.cancelable && ev.preventDefault();
            document.addEventListener('touchmove', blockScroll.current, { passive: false });
            begin(x, y, true);
            // Show the selection mode right away, even before the finger moves.
            if (drag.current) drag.current.active = true;
            update();
          }, LONG_PRESS_MS),
        };
        return;
      }
      e.preventDefault(); // no text selection while dragging
      root.focus({ preventScroll: true });
      begin(e.clientX, e.clientY, e.ctrlKey || e.metaKey || e.shiftKey);
    },
    [panel, rootRef, tick, stop, update],
  );

  /** True once after a drag ended (lets the panel skip its "click on empty space clears" rule). */
  const consumeDrag = () => {
    const was = justDragged.current;
    justDragged.current = false;
    return was;
  };

  return { rect, onPointerDown, consumeDrag };
}
