import { isTreeLocked } from '../../utils/permissions';
import { memo, useRef } from 'react';
import { Check, EllipsisVertical, Lock, Share2, Star } from 'lucide-react';
import type { FileItem, PanelId } from '../../types';
import { FileIcon, Thumbnail } from './FileIcon';
import { DroppableFolder } from './DroppableFolder';
import { startTouchDrag, useDraggableItem } from '../../hooks/useDragDrop';
import { formatBytes, getFileKind, typeLabel } from '../../utils/files';
import { formatDate } from '../../utils/format';
import { cn } from '../../utils/format';
import { fileService } from '../../services';
import { useT } from '../../i18n';

export type ItemEvent = 'click' | 'dblclick' | 'context' | 'menu' | 'check' | 'longpress';
export type ItemHandler = (type: ItemEvent, e: React.MouseEvent | React.TouchEvent | { clientX: number; clientY: number }, item: FileItem) => void;

export interface ItemProps {
  item: FileItem;
  panel: PanelId;
  selected: boolean;
  focused: boolean;
  flash: boolean;
  cut: boolean;
  chainIds: string[];
  onEvent: ItemHandler;
  getItems: (ids: string[]) => FileItem[];
  compact?: boolean;
}

/**
 * Long-press (touch). Without `onDrag` the callback fires as soon as the press is held.
 * With `onDrag`, holding arms the item: moving the finger then starts a touch drag, while
 * releasing without moving fires the callback (context menu). `fired` tells click handlers the tap was consumed.
 */
export function useLongPress(cb: (x: number, y: number) => void, ms = 480, onDrag?: (x: number, y: number) => void) {
  const t = useRef<number>();
  const fired = useRef(false);
  const armed = useRef(false);
  const start = useRef({ x: 0, y: 0 });
  const blockScroll = useRef<((e: TouchEvent) => void) | null>(null);
  const unblock = () => {
    if (blockScroll.current) document.removeEventListener('touchmove', blockScroll.current);
    blockScroll.current = null;
  };
  return {
    fired,
    handlers: {
      onTouchStart: (e: React.TouchEvent) => {
        fired.current = false;
        armed.current = false;
        const p = e.touches[0];
        start.current = { x: p.clientX, y: p.clientY };
        t.current = window.setTimeout(() => {
          fired.current = true;
          navigator.vibrate?.(12);
          if (!onDrag) return cb(p.clientX, p.clientY);
          armed.current = true;
          blockScroll.current = (ev: TouchEvent) => ev.preventDefault();
          document.addEventListener('touchmove', blockScroll.current, { passive: false });
        }, ms);
      },
      onTouchMove: (e: React.TouchEvent) => {
        const p = e.touches[0];
        const moved = Math.hypot(p.clientX - start.current.x, p.clientY - start.current.y) > 10;
        if (!moved) return;
        if (armed.current && onDrag) {
          armed.current = false;
          unblock();
          onDrag(p.clientX, p.clientY);
        } else window.clearTimeout(t.current);
      },
      onTouchEnd: () => {
        window.clearTimeout(t.current);
        unblock();
        if (armed.current) {
          armed.current = false;
          cb(start.current.x, start.current.y);
        }
      },
      onTouchCancel: () => {
        window.clearTimeout(t.current);
        unblock();
        armed.current = false;
      },
    },
  };
}

function FolderPreview({ item }: { item: FileItem }) {
  const ids = item.previewIds ?? [];
  if (!ids.length)
    return (
      <div className="flex h-full w-full items-center justify-center bg-sky-500/[0.07]">
        <FileIcon item={item} className="size-11" />
      </div>
    );
  return (
    <div className="relative flex h-full w-full items-center justify-center bg-sky-500/[0.07]">
      <FileIcon item={item} className="size-11 opacity-90" />
      <div className="absolute right-2 bottom-2 flex -space-x-3">
        {ids.map((id, i) => (
          <img
            key={id}
            src={fileService.getThumbnailUrl({ id, name: 'x.jpg', type: 'file', extension: 'jpg' } as FileItem, 64)}
            alt=""
            loading="lazy"
            draggable={false}
            className="size-7 rounded border-2 border-surface object-cover shadow-sm"
            style={{ transform: `rotate(${(i - 1) * 6}deg)` }}
          />
        ))}
      </div>
    </div>
  );
}

export const FileCard = memo(function FileCard({ item, panel, selected, focused, flash, cut, chainIds, onEvent, getItems, compact }: ItemProps) {
  const { t } = useT();
  const drag = useDraggableItem(item, panel, getItems);
  const lp = useLongPress((x, y) => onEvent('longpress', { clientX: x, clientY: y }, item), 480, (x, y) => startTouchDrag(item, panel, getItems, x, y));
  const kind = getFileKind(item);
  const isFolder = item.type === 'folder';

  const body = (
    <div
      {...drag}
      {...lp.handlers}
      data-item-id={item.id}
      role="option"
      aria-selected={selected}
      tabIndex={-1}
      onClick={(e) => (lp.fired.current ? (lp.fired.current = false) : onEvent('click', e, item))}
      onDoubleClick={(e) => onEvent('dblclick', e, item)}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!lp.fired.current) onEvent('context', e, item);
      }}
      title={item.name}
      className={cn(
        'group no-select relative flex cursor-default flex-col overflow-hidden rounded-lg border bg-surface transition-[border-color,background-color,box-shadow,opacity] duration-150',
        selected ? 'border-accent bg-accent-soft ring-1 ring-accent' : 'border-line hover:border-line-strong hover:bg-surface-2',
        focused && !selected && 'ring-1 ring-line-strong',
        flash && 'animate-flash',
        cut && 'opacity-50',
      )}
    >
      <div className={cn('relative w-full overflow-hidden border-b border-line/70 bg-surface-2', compact ? 'aspect-[4/3]' : 'aspect-[16/11]')}>
        {isFolder ? <FolderPreview item={item} /> : kind === 'image' ? <Thumbnail item={item} className="h-full w-full" /> : <Thumbnail item={item} className="h-full w-full" iconClass={compact ? 'size-8' : 'size-10'} />}
        {!isFolder && !compact && <span className="absolute bottom-1.5 left-1.5 rounded bg-black/55 px-1.5 py-px font-mono text-[10px] font-medium tracking-wide text-white uppercase">{item.extension ?? '—'}</span>}
        <button
          type="button"
          aria-label={selected ? t('files.item.deselect') : t('files.item.select')}
          onClick={(e) => {
            e.stopPropagation();
            onEvent('check', e, item);
          }}
          className={cn(
            'absolute top-1.5 left-1.5 flex size-5 items-center justify-center rounded border transition-opacity',
            selected ? 'border-accent bg-accent text-white opacity-100' : 'border-white/70 bg-black/30 text-transparent opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-70',
          )}
        >
          <Check className="size-3.5" strokeWidth={3} />
        </button>
        {!compact && (
          <button
            type="button"
            aria-label={t('files.item.moreActions')}
            onClick={(e) => {
              e.stopPropagation();
              onEvent('menu', e, item);
            }}
            className="absolute top-1.5 right-1.5 flex size-6 items-center justify-center rounded-md bg-black/40 text-white opacity-0 transition-opacity group-hover:opacity-100 hover:bg-black/60 [@media(hover:none)]:opacity-80"
          >
            <EllipsisVertical className="size-3.5" />
          </button>
        )}
        <div className="absolute right-1.5 bottom-1.5 flex gap-1">
          {item.isStarred && <Star className="size-3.5 fill-amber-400 text-amber-400 drop-shadow" />}
          {item.isShared && <Share2 className="size-3.5 text-white drop-shadow" />}
          {item.readOnly && <Lock className="size-3.5 text-white drop-shadow" />}
        </div>
      </div>
      <div className={cn('flex min-w-0 items-start gap-2', compact ? 'px-2 py-1.5' : 'px-2.5 py-2')}>
        <FileIcon item={item} className="mt-0.5 size-4" />
        <div className="min-w-0 flex-1">
          <p className={cn('truncate font-medium', compact ? 'text-[12px]' : 'text-[13px]')}>{item.name}</p>
          {!compact && (
            <p className="truncate text-[11.5px] text-muted">
              {isFolder ? (item.itemCount === undefined ? '—' : t('files.item.itemCount', { count: item.itemCount })) : `${formatBytes(item.size)} · ${typeLabel(item)}`}
              <span className="text-faint"> · {formatDate(item.modifiedAt)}</span>
            </p>
          )}
        </div>
      </div>
    </div>
  );

  if (!isFolder) return body;
  return (
    <DroppableFolder folderId={item.id} chainIds={chainIds} readOnly={isTreeLocked(item)} className="rounded-lg">
      {body}
    </DroppableFolder>
  );
});
