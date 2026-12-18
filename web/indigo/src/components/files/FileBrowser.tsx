import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { FolderOpen, Upload } from 'lucide-react';
import type { FileItem, PanelId, SortDirection, SortField, ViewMode } from '../../types';
import { FileGrid } from './FileGrid';
import { FileList } from './FileList';
import type { ItemHandler } from './FileCard';
import { buildBackgroundMenu, buildItemMenu } from './FileContextMenu';
import { Menu, type MenuItem } from '../common/Menu';
import { EmptyState, ErrorState, LoadingState } from '../common/ui';
import { useBrowser } from '../../stores/browserStore';
import { useUi } from '../../stores/uiStore';
import { useMarqueeSelection } from '../../hooks/useMarqueeSelection';
import { useDropTarget } from '../../hooks/useDragDrop';
import { fileActions } from '../../hooks/fileActions';
import { dialogs } from '../../stores/dialogStore';
import { isPreviewable } from '../../utils/files';
import { cn } from '../../utils/format';
import { useT } from '../../i18n';

const PAGE = 150;

export interface FileBrowserProps {
  panel: PanelId;
  items: FileItem[];
  loading: boolean;
  error?: string | null;
  onRetry?: () => void;
  /** Tooltip when the open folder is a protected system location. */
  lockHint?: string;
  /** Label of the error state's action (default: Retry). */
  retryLabel?: string;
  viewMode: ViewMode;
  onViewMode?: (v: ViewMode) => void;
  /** Folder shown by this browser; `undefined` for flat lists (recent, starred, search) — disables background drop. */
  folderId: string | null | undefined;
  /** Ancestor ids root→current folder (inclusive). */
  chainIds: string[];
  readOnly?: boolean;
  compact?: boolean;
  showLocation?: boolean;
  sortField?: SortField;
  sortDir?: SortDirection;
  onSort?: (f: SortField) => void;
  emptyState?: ReactNode;
  onUpload?: () => void;
  onUploadFolder?: () => void;
  onRefresh?: () => void;
  className?: string;
  /** Folder name for the drop overlay ("Move into …", "Copy into …"). */
  dropName?: string;
}

/**
 * Panel-agnostic file browser body: selection (click / Ctrl / Shift / touch),
 * keyboard shortcuts, context menus, background drop target and incremental rendering.
 * Used by the main Files page, the Drop Zone and flat-list pages.
 */
export function FileBrowser(props: FileBrowserProps) {
  const { panel, items, loading, error, onRetry, retryLabel, viewMode, folderId, chainIds, readOnly, compact, showLocation, sortField, sortDir, onSort, emptyState, className } = props;
  const { t } = useT();
  const nav = useBrowser((s) => (panel === 'main' ? s.main : s.dropzone));
  const setSelection = useBrowser((s) => s.setSelection);
  const setFocused = useBrowser((s) => s.setFocused);
  const setActivePanel = useBrowser((s) => s.setActivePanel);
  const flashIds = useUi((s) => s.flashIds);
  const clipboard = useUi((s) => s.clipboard);
  const dragging = useUi((s) => s.dragging);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const rootRef = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const lastPointer = useRef<string>('mouse');
  const collapseTimer = useRef<number | undefined>(undefined);

  const selected = useMemo(() => new Set(nav.selectedIds), [nav.selectedIds]);
  const cutIds = useMemo(() => new Set(clipboard?.mode === 'cut' ? clipboard.ids : []), [clipboard]);
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const getItems = useCallback((ids: string[]) => ids.map((id) => byId.get(id)).filter(Boolean) as FileItem[], [byId]);

  // Reset paging when content changes identity (navigation)
  useEffect(() => setLimit(PAGE), [folderId, items.length === 0]);
  // Drop stale ids from selection after mutations
  useEffect(() => {
    useBrowser.getState().pruneSelection(panel, new Set(items.map((i) => i.id)));
  }, [items, panel]);

  // Incremental rendering for large folders
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => e[0].isIntersecting && setLimit((l) => l + PAGE), { root: rootRef.current, rootMargin: '400px' });
    io.observe(el);
    return () => io.disconnect();
  }, [limit, items.length]);

  const visible = useMemo(() => items.slice(0, limit), [items, limit]);


  const openMenuFor = useCallback(
    (item: FileItem, x: number, y: number, only = false) => {
      // The item's own ⋯ button (only = true) acts on that item and leaves the selection alone.
      if (only) {
        setMenu({ x, y, items: buildItemMenu({ item, selection: [item], panel, siblings: itemsRef.current, readOnly }) });
        return;
      }
      const st = useBrowser.getState()[panel];
      let sel = st.selectedIds;
      if (!sel.includes(item.id)) {
        sel = [item.id];
        setSelection(panel, sel, item.id);
      }
      setMenu({ x, y, items: buildItemMenu({ item, selection: getItems(sel), panel, siblings: itemsRef.current, readOnly }) });
    },
    [panel, getItems, setSelection, readOnly],
  );

  const onEvent: ItemHandler = useCallback(
    (type, e, item) => {
      setActivePanel(panel);
      const st = useBrowser.getState()[panel];
      const me = e as React.MouseEvent;
      switch (type) {
        case 'click': {
          rootRef.current?.focus({ preventScroll: true });
          const touch = lastPointer.current === 'touch';
          if (me.shiftKey && st.anchorId) {
            const list = itemsRef.current;
            const a = list.findIndex((i) => i.id === st.anchorId);
            const b = list.findIndex((i) => i.id === item.id);
            if (a !== -1 && b !== -1) {
              const range = list.slice(Math.min(a, b), Math.max(a, b) + 1).map((i) => i.id);
              setSelection(panel, me.ctrlKey || me.metaKey ? [...new Set([...st.selectedIds, ...range])] : range);
              setFocused(panel, item.id);
              return;
            }
          }
          if (me.ctrlKey || me.metaKey || (touch && st.selectedIds.length > 0)) {
            const has = st.selectedIds.includes(item.id);
            setSelection(panel, has ? st.selectedIds.filter((i) => i !== item.id) : [...st.selectedIds, item.id], item.id);
          } else if (touch) {
            fileActions.openItem(item, panel, itemsRef.current);
          } else if (st.selectedIds.length > 1 && st.selectedIds.includes(item.id)) {
            // Inside a multi-selection a click narrows it only if no double-click follows, so
            // double-clicking a selected file previews it and keeps the selection.
            window.clearTimeout(collapseTimer.current);
            collapseTimer.current = window.setTimeout(() => setSelection(panel, [item.id], item.id), 280);
          } else setSelection(panel, [item.id], item.id);
          setFocused(panel, item.id);
          break;
        }
        case 'check': {
          const has = st.selectedIds.includes(item.id);
          setSelection(panel, has ? st.selectedIds.filter((i) => i !== item.id) : [...st.selectedIds, item.id], item.id);
          break;
        }
        case 'dblclick':
          window.clearTimeout(collapseTimer.current);
          if (lastPointer.current !== 'touch') fileActions.openItem(item, panel, itemsRef.current);
          break;
        case 'context':
          // Touch long-press also fires `contextmenu`; on touch, long-press selects instead.
          if (lastPointer.current === 'touch') break;
          openMenuFor(item, me.clientX, me.clientY);
          break;
        case 'longpress':
          // Touch: long-press enters (or extends) selection mode; the ⋯ button opens the actions.
          if (!st.selectedIds.includes(item.id)) setSelection(panel, [...st.selectedIds, item.id], item.id);
          setFocused(panel, item.id);
          break;
        case 'menu': {
          const r = (me.currentTarget as HTMLElement).getBoundingClientRect();
          openMenuFor(item, r.left, r.bottom + 4, true);
          break;
        }
      }
    },
    [panel, setSelection, setFocused, setActivePanel, openMenuFor],
  );

  const selectAll = useCallback(() => setSelection(panel, itemsRef.current.map((i) => i.id)), [panel, setSelection]);

  const onBackgroundMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    // No native menu / callout on a touch long-press over the panel; desktop right-click opens ours.
    if (lastPointer.current === 'touch') return;
    if (folderId === undefined) return;
    setActivePanel(panel);
    // With items selected, a right-click anywhere in the panel (gaps between tiles included) acts on
    // them instead of dropping the selection; Escape or a click on empty space clears it first.
    const sel = getItems(useBrowser.getState()[panel].selectedIds);
    if (sel.length) {
      setMenu({ x: e.clientX, y: e.clientY, items: buildItemMenu({ item: sel[0], selection: sel, panel, siblings: itemsRef.current, readOnly }) });
      return;
    }
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: buildBackgroundMenu({
        folderId,
        panel,
        readOnly,
        lockHint: props.lockHint,
        onUpload: props.onUpload,
        onUploadFolder: props.onUploadFolder,
        onSelectAll: selectAll,
        onRefresh: () => props.onRefresh?.(),
        viewMode,
        onViewMode: (v) => props.onViewMode?.(v),
      }),
    });
  };

  // ---------- "Show in folder": select, scroll to and highlight the item once it is listed ----------
  const revealing = useUi((s) => s.reveal);
  const mainFolder = useBrowser((s) => s.main.currentFolderId);
  useEffect(() => {
    // Wait until the main browser has switched to the folder (switching clears the selection).
    if (panel !== 'main' || !revealing || mainFolder !== revealing.folderId) return;
    const reveal = revealing.id;
    const idx = items.findIndex((i) => i.id === reveal);
    if (idx === -1) return;
    useUi.getState().set({ reveal: null });
    if (idx >= limit) setLimit(idx + PAGE);
    setSelection('main', [reveal], reveal);
    setFocused('main', reveal);
    useUi.getState().flash([reveal]);
    requestAnimationFrame(() => requestAnimationFrame(() => rootRef.current?.querySelector(`[data-item-id="${CSS.escape(reveal)}"]`)?.scrollIntoView({ block: 'center' })));
  }, [panel, revealing, mainFolder, items, limit, setSelection, setFocused]);

  // ---------- Keyboard ----------
  const columns = () => {
    const grid = rootRef.current?.querySelector<HTMLElement>('[data-grid]');
    if (!grid || viewMode !== 'grid') return 1;
    return getComputedStyle(grid).gridTemplateColumns.split(' ').length || 1;
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, textarea, select')) return;
    const st = useBrowser.getState()[panel];
    const list = itemsRef.current;
    const mod = e.ctrlKey || e.metaKey;
    const sel = getItems(st.selectedIds);
    const focusIdx = list.findIndex((i) => i.id === (st.focusedId ?? st.selectedIds[st.selectedIds.length - 1]));
    const moveFocus = (delta: number) => {
      e.preventDefault();
      const next = list[Math.max(0, Math.min(list.length - 1, focusIdx === -1 ? 0 : focusIdx + delta))];
      if (!next) return;
      if (e.shiftKey && st.anchorId) {
        const a = list.findIndex((i) => i.id === st.anchorId);
        const b = list.indexOf(next);
        setSelection(panel, list.slice(Math.min(a, b), Math.max(a, b) + 1).map((i) => i.id));
      } else setSelection(panel, [next.id], next.id);
      setFocused(panel, next.id);
      if (list.indexOf(next) >= limit) setLimit(list.indexOf(next) + PAGE);
      requestAnimationFrame(() => rootRef.current?.querySelector(`[data-item-id="${next.id}"]`)?.scrollIntoView({ block: 'nearest' }));
    };
    const key = e.key;
    if (key === 'ArrowDown') return moveFocus(columns());
    if (key === 'ArrowUp') return moveFocus(-columns());
    if (key === 'ArrowRight' && !e.altKey) return moveFocus(1);
    if (key === 'ArrowLeft' && !e.altKey) return moveFocus(-1);
    if (key === 'Home') return moveFocus(-list.length);
    if (key === 'End') return moveFocus(list.length);
    const write = folderId !== undefined;
    const handled = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (mod && key.toLowerCase() === 'a') return handled(), selectAll();
    if (mod && key.toLowerCase() === 'c') return handled(), fileActions.copyToClipboard(sel, 'copy');
    if (mod && key.toLowerCase() === 'x') return handled(), fileActions.copyToClipboard(sel, 'cut');
    if (mod && key.toLowerCase() === 'v' && write) return handled(), fileActions.paste(folderId ?? null);
    if (mod && key.toLowerCase() === 'd' && sel.length) return handled(), fileActions.duplicate(sel);
    if (mod && e.shiftKey && key.toLowerCase() === 'n' && write) return handled(), fileActions.createFolder(folderId ?? null, panel);
    if (key === 'Escape') {
      if (st.selectedIds.length) handled();
      return useBrowser.getState().clearSelection(panel);
    }
    if (key === 'Delete' || (key === 'Backspace' && e.metaKey)) return handled(), e.shiftKey ? fileActions.deletePermanently(sel) : fileActions.trash(sel);
    if (key === 'F2' && sel.length) return handled(), fileActions.renameMany(sel);
    if (key === 'Enter' && e.altKey && sel.length) return handled(), fileActions.info(sel);
    if (key === 'Enter' && sel.length === 1) return handled(), fileActions.openItem(sel[0], panel, list);
    // Space previews the focused item; a multi-selection stays as it is.
    const focusedItem = list.find((i) => i.id === st.focusedId) ?? (sel.length === 1 ? sel[0] : undefined);
    if (key === ' ' && focusedItem && isPreviewable(focusedItem)) return handled(), fileActions.preview(focusedItem, list);
    if (key === '?' && !mod) return handled(), dialogs.shortcuts();
  };

  // ---------- Drag (rubber-band) selection ----------
  const marquee = useMarqueeSelection(rootRef, panel);

  // ---------- Background drop ----------
  const { dropState, dropMode, dropHandlers } = useDropTarget({ folderId: folderId === undefined ? undefined : folderId, chainIds, readOnly });
  const { ref: dropRef, ...dropEvents } = dropHandlers;
  const setRootRef = useCallback(
    (el: HTMLDivElement | null) => {
      (rootRef as React.MutableRefObject<HTMLDivElement | null>).current = el;
      dropRef(el);
    },
    [dropRef],
  );

  const content = error ? (
    <ErrorState message={error} onRetry={onRetry} retryLabel={retryLabel} />
  ) : loading && !items.length ? (
    <LoadingState />
  ) : !items.length ? (
    (emptyState ?? (
      <EmptyState
        icon={<FolderOpen className="size-5" />}
        title={t('files.browser.emptyTitle')}
        description={folderId !== undefined && !readOnly ? t('files.browser.emptyHint') : undefined}
      />
    ))
  ) : viewMode === 'grid' ? (
    <FileGrid items={visible} panel={panel} selected={selected} focusedId={nav.focusedId} flashIds={flashIds} cutIds={cutIds} chainIds={chainIds} onEvent={onEvent} getItems={getItems} compact={compact} />
  ) : (
    <FileList items={visible} panel={panel} selected={selected} focusedId={nav.focusedId} flashIds={flashIds} cutIds={cutIds} chainIds={chainIds} onEvent={onEvent} getItems={getItems} compact={compact} sortField={sortField} sortDir={sortDir} onSort={onSort} showLocation={showLocation} />
  );

  const showOverlay = dropState === 'valid' && (!dragging || dragging.source !== panel || dragging.parentId !== folderId);

  return (
    <div
      ref={setRootRef}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onPointerDownCapture={(e) => (lastPointer.current = e.pointerType)}
      onPointerDown={marquee.onPointerDown}
      onFocus={() => setActivePanel(panel)}
      onClick={(e) => {
        if (marquee.consumeDrag()) return; // the end of a drag selection, not a click on empty space
        if (!(e.target as HTMLElement).closest('[data-item-id], button, a, input')) useBrowser.getState().clearSelection(panel);
      }}
      onContextMenu={onBackgroundMenu}
      {...dropEvents}
      aria-label={panel === 'main' ? t('files.browser.ariaMain') : t('files.browser.ariaDropzone')}
      className={cn('touch-surface relative min-h-0 flex-1 overflow-auto outline-none', compact ? 'p-2' : 'p-3 md:p-4', className)}
    >
      {marquee.rect && <div aria-hidden className="pointer-events-none absolute z-20 rounded-sm border border-accent bg-accent/15" style={marquee.rect} />}
      <div data-bg className="min-h-full">
        {content}
        {items.length > limit && <div ref={sentinel} className="py-6 text-center text-[12px] text-faint">{t('files.browser.loadingMore', { shown: limit, total: items.length })}</div>}
        {loading && items.length > 0 && <div className="pointer-events-none absolute top-2 right-3 size-1.5 animate-pulse rounded-full bg-accent" aria-label={t('files.browser.refreshing')} />}
      </div>
      {(showOverlay || dropState === 'invalid') && (
        <div
          className={cn(
            'pointer-events-none sticky bottom-3 z-10 mx-auto mt-2 flex w-fit items-center gap-2 rounded-full border px-3 py-1.5 text-[12.5px] font-medium shadow-lg animate-slide-up',
            dropState === 'valid' ? 'border-accent bg-elevated text-accent' : 'border-danger/50 bg-elevated text-danger',
          )}
        >
          <Upload className="size-3.5" />
          {dropState === 'valid' ? (props.dropName ? t(`files.browser.dropInto.${dropMode}`, { name: props.dropName }) : t(`files.browser.dropHere.${dropMode}`)) : readOnly ? t('files.browser.readOnly') : t('files.browser.cantDrop')}
        </div>
      )}
      {dropState && <div className={cn('pointer-events-none absolute inset-1 rounded-lg border-2 border-dashed', dropState === 'valid' ? 'border-accent/70 bg-accent-soft/40' : 'border-danger/50')} />}
      {menu && <Menu {...menu} onClose={() => setMenu(null)} />}
    </div>
  );
}
