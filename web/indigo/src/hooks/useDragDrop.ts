import { useCallback, useRef, useState, type DragEvent } from 'react';
import { useUi } from '../stores/uiStore';
import { useBrowser } from '../stores/browserStore';
import { fileActions, canWrite } from './fileActions';
import type { FileItem, PanelId } from '../types';
import { getFileKind } from '../utils/files';
import { t } from '../i18n';

export const DRAG_MIME = 'application/x-lanova-items';

/**
 * Native HTML5 drag-and-drop is unreliable on touch screens (iOS ignores it, Android starts it on
 * long-press and fights scrolling / the context menu). Touch devices use the touch-drag fallback below.
 */
const HAS_FINE_POINTER = typeof window !== 'undefined' && window.matchMedia('(any-pointer: fine)').matches;

/** Builds the semi-transparent drag preview (icon + name, count badge for multi-select). */
function buildDragImage(items: FileItem[]): HTMLElement {
  const el = document.createElement('div');
  const dark = document.documentElement.classList.contains('dark');
  const first = items[0];
  const kind = getFileKind(first);
  const color = kind === 'folder' ? '#38bdf8' : kind === 'image' ? '#34d399' : kind === 'pdf' ? '#f87171' : kind === 'video' ? '#e879f9' : kind === 'audio' ? '#fb923c' : '#a5b4fc';
  el.style.cssText = `position:fixed;top:-1000px;left:-1000px;display:flex;align-items:center;gap:8px;padding:7px 12px 7px 9px;border-radius:8px;font:500 13px Inter,system-ui,sans-serif;max-width:260px;white-space:nowrap;box-shadow:0 8px 24px rgba(0,0,0,.25);background:${dark ? 'rgba(28,30,36,.92)' : 'rgba(255,255,255,.95)'};color:${dark ? '#e8eaee' : '#14171c'};border:1px solid ${dark ? '#343842' : '#cfd4db'};`;
  const icon = kind === 'folder'
    ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>`
    : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>`;
  const name = document.createElement('span');
  name.textContent = items.length > 1 ? t('files.drag.andMore', { name: first.name, count: items.length - 1 }) : first.name;
  name.style.cssText = 'overflow:hidden;text-overflow:ellipsis';
  el.innerHTML = icon;
  el.appendChild(name);
  if (items.length > 1) {
    const b = document.createElement('span');
    b.textContent = String(items.length);
    b.style.cssText = 'margin-left:4px;min-width:20px;height:20px;padding:0 6px;border-radius:10px;background:#6d6dfa;color:#fff;font-size:11.5px;font-weight:600;display:inline-flex;align-items:center;justify-content:center';
    el.appendChild(b);
  }
  document.body.appendChild(el);
  return el;
}

/** Make a file/folder draggable. Drags the whole selection when the item is part of it. */
export function useDraggableItem(item: FileItem, panel: PanelId, getItems: (ids: string[]) => FileItem[]) {
  const onDragStart = useCallback(
    (e: DragEvent) => {
      const b = useBrowser.getState();
      const state = panel === 'main' ? b.main : b.dropzone;
      let ids = state.selectedIds;
      if (!ids.includes(item.id)) {
        ids = [item.id];
        b.setSelection(panel, ids, item.id);
      }
      const items = getItems(ids);
      if (!items.length) return;
      e.dataTransfer.effectAllowed = 'copyMove';
      e.dataTransfer.setData(DRAG_MIME, JSON.stringify(ids));
      e.dataTransfer.setData('text/plain', items.map((i) => i.name).join('\n'));
      const img = buildDragImage(items);
      e.dataTransfer.setDragImage(img, 14, 16);
      window.setTimeout(() => img.remove(), 0);
      const parents = new Set(items.map((i) => i.parentId));
      useUi.getState().set({
        dragging: { ids, source: panel, parentId: parents.size === 1 ? items[0].parentId : '__mixed__', folderIds: items.filter((i) => i.type === 'folder').map((i) => i.id) },
      });
    },
    [item.id, panel, getItems],
  );
  const onDragEnd = useCallback(() => useUi.getState().set({ dragging: null }), []);
  return { draggable: HAS_FINE_POINTER, onDragStart, onDragEnd };
}

export interface DropTargetOptions {
  /** Destination folder for a drop. undefined disables the target. */
  folderId: string | null | undefined;
  /** Ancestor chain of the destination (root→destination, inclusive), for circular-move checks. */
  chainIds: string[];
  readOnly?: boolean;
  /** Stop propagation so a parent panel does not also highlight. */
  nested?: boolean;
}

type Validity = 'valid' | 'invalid' | null;
/** What a drop here would do: mouse drops move (copy with Ctrl/Alt), OS files upload, touch drops ask. */
export type DropMode = 'move' | 'copy' | 'upload' | 'choose';
type TargetOpts = Pick<DropTargetOptions, 'folderId' | 'chainIds' | 'readOnly'>;

function computeValidity({ folderId, chainIds, readOnly }: TargetOpts, external: boolean): Validity {
  if (folderId === undefined) return null;
  if (readOnly || !canWrite(external ? 'files.upload' : 'files.move')) return 'invalid';
  if (external) return 'valid';
  const d = useUi.getState().dragging;
  if (!d) return 'valid';
  if (d.ids.includes(folderId ?? '')) return 'invalid';
  if (d.folderIds.some((f) => chainIds.includes(f))) return 'invalid';
  if (d.parentId === folderId) return 'invalid';
  return 'valid';
}

/**
 * Small "Move here / Copy here" menu at the point where a touch drag ended. Closes on a choice,
 * a tap elsewhere or Escape (nothing happens then).
 */
function chooseDropMode(x: number, y: number, done: (mode: 'move' | 'copy') => void) {
  const menu = document.createElement('div');
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', t('files.drop.title'));
  menu.className = 'fixed z-[9999] flex min-w-40 flex-col rounded-lg border border-line bg-surface p-1 text-[13.5px] text-fg shadow-lg';
  const close = () => {
    menu.remove();
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', esc, true);
  };
  const outside = (e: Event) => !menu.contains(e.target as Node) && close();
  const esc = (e: KeyboardEvent) => e.key === 'Escape' && close();
  (['move', 'copy'] as const).forEach((mode) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.className = 'rounded-md px-3 py-2.5 text-left hover:bg-hover active:bg-hover';
    b.textContent = t(mode === 'move' ? 'files.drop.move' : 'files.drop.copy');
    b.onclick = () => {
      close();
      done(mode);
    };
    menu.appendChild(b);
  });
  document.body.appendChild(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x - r.width / 2, window.innerWidth - r.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y - r.height - 12, window.innerHeight - r.height - 8))}px`;
  // Wait for the touch that ended the drag to finish before listening for outside taps.
  window.setTimeout(() => {
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', esc, true);
  }, 0);
  (menu.firstElementChild as HTMLElement | null)?.focus();
}

/** Drop targets known to the touch-drag fallback, keyed by their DOM element. */
const touchTargets = new Map<Element, { get: () => TargetOpts; setState: (v: Validity) => void; setMode: (m: DropMode) => void }>();

/** Innermost registered drop target under a screen point (mirrors `nested` stopPropagation). */
function targetAt(x: number, y: number) {
  let el: Element | null = document.elementFromPoint(x, y);
  while (el) {
    const t = touchTargets.get(el);
    if (t && t.get().folderId !== undefined) return { el, t };
    el = el.parentElement;
  }
  return null;
}

/**
 * Touch drag: called after a long-press once the finger starts moving. Shows the same drag ghost,
 * highlights drop targets under the finger and moves the items on release. Returns a cleanup fn.
 */
export function startTouchDrag(item: FileItem, panel: PanelId, getItems: (ids: string[]) => FileItem[], x: number, y: number) {
  const b = useBrowser.getState();
  const st = panel === 'main' ? b.main : b.dropzone;
  let ids = st.selectedIds;
  if (!ids.includes(item.id)) {
    ids = [item.id];
    b.setSelection(panel, ids, item.id);
  }
  const items = getItems(ids);
  if (!items.length) return;
  const parents = new Set(items.map((i) => i.parentId));
  useUi.getState().set({ dragging: { ids, source: panel, parentId: parents.size === 1 ? items[0].parentId : '__mixed__', folderIds: items.filter((i) => i.type === 'folder').map((i) => i.id) } });
  navigator.vibrate?.(8);

  const ghost = buildDragImage(items);
  ghost.style.pointerEvents = 'none';
  ghost.style.zIndex = '9999';
  ghost.style.opacity = '0.92';
  const place = (px: number, py: number) => {
    ghost.style.left = `${px - 14}px`;
    ghost.style.top = `${py - 44}px`;
  };
  place(x, y);

  let current: ReturnType<typeof targetAt> = null;
  let lastY = y;
  let scrollRaf = 0;
  const setCurrent = (next: ReturnType<typeof targetAt>) => {
    if (current?.el === next?.el) {
      next?.t.setState(computeValidity(next.t.get(), false));
      return;
    }
    current?.t.setState(null);
    current = next;
    current?.t.setMode(canWrite('files.copy') ? 'choose' : 'move');
    current?.t.setState(computeValidity(current.t.get(), false));
  };
  // Auto-scroll the nearest scroll container when the finger is near its top/bottom edge.
  const autoScroll = () => {
    const el = document.elementFromPoint(x, lastY);
    let sc: HTMLElement | null = el as HTMLElement | null;
    while (sc && !(sc.scrollHeight > sc.clientHeight && /auto|scroll/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement;
    if (sc) {
      const r = sc.getBoundingClientRect();
      const edge = 48;
      if (lastY < r.top + edge) sc.scrollTop -= 10;
      else if (lastY > r.bottom - edge) sc.scrollTop += 10;
    }
    scrollRaf = requestAnimationFrame(autoScroll);
  };
  scrollRaf = requestAnimationFrame(autoScroll);

  const onMove = (e: TouchEvent) => {
    e.preventDefault(); // stop the page from scrolling while dragging
    const p = e.touches[0];
    if (!p) return;
    x = p.clientX;
    lastY = p.clientY;
    place(p.clientX, p.clientY);
    setCurrent(targetAt(p.clientX, p.clientY));
  };
  const finish = (commit: boolean) => {
    cancelAnimationFrame(scrollRaf);
    document.removeEventListener('touchmove', onMove);
    document.removeEventListener('touchend', onEnd);
    document.removeEventListener('touchcancel', onCancel);
    ghost.remove();
    const target = current;
    current?.t.setState(null);
    current = null;
    if (commit && target && computeValidity(target.t.get(), false) === 'valid') {
      const dest = target.t.get().folderId as string | null;
      // Touch has no Ctrl key: ask whether to move or copy (move only without copy permission).
      if (canWrite('files.copy')) chooseDropMode(x, lastY, (mode) => void fileActions.transferItems(ids, dest, mode));
      else void fileActions.transferItems(ids, dest, 'move');
    }
    useUi.getState().set({ dragging: null });
  };
  const onEnd = () => finish(true);
  const onCancel = () => finish(false);
  document.addEventListener('touchmove', onMove, { passive: false });
  document.addEventListener('touchend', onEnd);
  document.addEventListener('touchcancel', onCancel);
}

/** Drop target for a folder tile or a whole panel background. Handles internal moves and OS file uploads. */
export function useDropTarget({ folderId, chainIds, readOnly, nested }: DropTargetOptions) {
  const [state, setState] = useState<Validity>(null);
  const [mode, setMode] = useState<DropMode>('move');
  const depth = useRef(0);

  const validity = useCallback(
    (e: DragEvent): Validity => {
      if (folderId === undefined) return null;
      const types = [...e.dataTransfer.types];
      const external = types.includes('Files') && !types.includes(DRAG_MIME);
      if (!external && !useUi.getState().dragging && !types.includes(DRAG_MIME)) return null;
      return computeValidity({ folderId, chainIds, readOnly }, external);
    },
    [folderId, chainIds, readOnly],
  );

  // Register with the touch-drag registry (keeps the latest options without re-registering).
  const opts = useRef<TargetOpts>({ folderId, chainIds, readOnly });
  opts.current = { folderId, chainIds, readOnly };
  const elRef = useRef<Element | null>(null);
  const ref = useCallback((el: Element | null) => {
    if (elRef.current) touchTargets.delete(elRef.current);
    elRef.current = el;
    if (el) touchTargets.set(el, { get: () => opts.current, setState, setMode });
  }, []);

  const onDragEnter = useCallback(
    (e: DragEvent) => {
      const v = validity(e);
      if (v === null) return;
      if (nested) e.stopPropagation();
      depth.current++;
      setState(v);
    },
    [validity, nested],
  );

  const onDragOver = useCallback(
    (e: DragEvent) => {
      const v = validity(e);
      if (v === null) return;
      if (nested) e.stopPropagation();
      if (v === 'valid') {
        e.preventDefault();
        const types = [...e.dataTransfer.types];
        const m: DropMode = types.includes('Files') && !types.includes(DRAG_MIME) ? 'upload' : (e.ctrlKey || e.altKey) && canWrite('files.copy') ? 'copy' : 'move';
        setMode(m);
        e.dataTransfer.dropEffect = m === 'move' ? 'move' : 'copy';
      } else {
        e.dataTransfer.dropEffect = 'none';
      }
    },
    [validity, nested],
  );

  const onDragLeave = useCallback(
    (e: DragEvent) => {
      if (folderId === undefined) return;
      if (nested) e.stopPropagation();
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setState(null);
    },
    [folderId, nested],
  );

  const onDrop = useCallback(
    (e: DragEvent) => {
      if (nested) e.stopPropagation();
      depth.current = 0;
      setState(null);
      if (folderId === undefined || validity(e) !== 'valid') return;
      e.preventDefault();
      const raw = e.dataTransfer.getData(DRAG_MIME);
      const dragging = useUi.getState().dragging;
      useUi.getState().set({ dragging: null });
      if (raw || dragging) {
        const ids: string[] = raw ? JSON.parse(raw) : dragging!.ids;
        void fileActions.transferItems(ids, folderId, (e.ctrlKey || e.altKey) && canWrite('files.copy') ? 'copy' : 'move');
      } else if (e.dataTransfer.files.length) {
        void fileActions.upload([...e.dataTransfer.files], folderId, false, true);
      }
    },
    [folderId, validity, nested],
  );

  return { dropState: state, dropMode: mode, dropHandlers: { ref, onDragEnter, onDragOver, onDragLeave, onDrop } };
}
