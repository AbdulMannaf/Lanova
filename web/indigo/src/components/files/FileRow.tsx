import { isTreeLocked } from '../../utils/permissions';
import { memo } from 'react';
import { Check, EllipsisVertical, Lock, Share2, Star } from 'lucide-react';
import { FileIcon, Thumbnail } from './FileIcon';
import { DroppableFolder } from './DroppableFolder';
import { useLongPress, type ItemProps } from './FileCard';
import { startTouchDrag, useDraggableItem } from '../../hooks/useDragDrop';
import { formatBytes, getFileKind, typeLabel } from '../../utils/files';
import { cn, formatDate } from '../../utils/format';
import { useT } from '../../i18n';

export const LIST_COLS = 'grid-cols-[minmax(0,1fr)_32px] sm:grid-cols-[minmax(0,1fr)_88px_32px] md:grid-cols-[minmax(0,1fr)_130px_88px_150px_40px]';
export const LIST_COLS_LOC = 'grid-cols-[minmax(0,1fr)_32px] sm:grid-cols-[minmax(0,1fr)_88px_32px] md:grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)_88px_150px_40px]';

export const FileRow = memo(function FileRow({ item, panel, selected, focused, flash, cut, chainIds, onEvent, getItems, compact, showLocation }: ItemProps & { showLocation?: boolean }) {
  const { t } = useT();
  const drag = useDraggableItem(item, panel, getItems);
  const lp = useLongPress((x, y) => onEvent('longpress', { clientX: x, clientY: y }, item), 480, (x, y) => startTouchDrag(item, panel, getItems, x, y));
  const isFolder = item.type === 'folder';

  const row = (
    <div
      {...drag}
      {...lp.handlers}
      data-item-id={item.id}
      role="row"
      aria-selected={selected}
      onClick={(e) => (lp.fired.current ? (lp.fired.current = false) : onEvent('click', e, item))}
      onDoubleClick={(e) => onEvent('dblclick', e, item)}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!lp.fired.current) onEvent('context', e, item);
      }}
      className={cn(
        'group no-select grid cursor-default items-center gap-3 rounded-md border px-2 transition-colors duration-100',
        compact ? 'h-8 grid-cols-[minmax(0,1fr)_auto]' : cn('h-10', showLocation ? LIST_COLS_LOC : LIST_COLS),
        selected ? 'border-accent/40 bg-accent-soft' : 'border-transparent hover:bg-hover',
        focused && !selected && 'border-line-strong',
        flash && 'animate-flash',
        cut && 'opacity-50',
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <button
          type="button"
          aria-label={selected ? t('files.item.deselect') : t('files.item.select')}
          onClick={(e) => {
            e.stopPropagation();
            onEvent('check', e, item);
          }}
          className={cn(
            'hidden size-4 shrink-0 items-center justify-center rounded border transition-opacity sm:flex',
            selected ? 'border-accent bg-accent text-white' : 'border-line-strong text-transparent opacity-0 group-hover:opacity-100',
            compact && '!hidden',
          )}
        >
          <Check className="size-3" strokeWidth={3} />
        </button>
        {!isFolder && getFileKind(item) === 'image' && !compact ? <Thumbnail item={item} size={64} className="size-6 shrink-0 rounded" iconClass="size-4" /> : <FileIcon item={item} className={compact ? 'size-4' : 'size-[18px]'} />}
        <span className={cn('truncate', compact ? 'text-[12.5px]' : 'text-[13px]')}>{item.name}</span>
        {item.isStarred && <Star className="size-3 shrink-0 fill-amber-400 text-amber-400" />}
        {item.isShared && <Share2 className="size-3 shrink-0 text-muted" />}
        {item.readOnly && <Lock className="size-3 shrink-0 text-muted" />}
      </div>
      {compact ? (
        <span className="text-[11.5px] text-faint tabular-nums">{isFolder ? (item.itemCount === undefined ? '—' : `${item.itemCount}`) : formatBytes(item.size)}</span>
      ) : (
        <>
          {showLocation ? <span className="hidden truncate text-[12.5px] text-muted md:block" title={item.location}>{item.location}</span> : <span className="hidden truncate text-[12.5px] text-muted md:block">{typeLabel(item)}</span>}
          <span className="hidden text-right text-[12.5px] text-muted tabular-nums sm:block">{isFolder ? (item.itemCount === undefined ? '—' : t('files.item.itemCount', { count: item.itemCount })) : formatBytes(item.size)}</span>
          <span className="hidden truncate text-[12.5px] text-muted md:block">{formatDate(item.modifiedAt, true)}</span>
          <button
            type="button"
            aria-label={t('files.item.moreActions')}
            onClick={(e) => {
              e.stopPropagation();
              onEvent('menu', e, item);
            }}
            className="flex size-7 items-center justify-center justify-self-end rounded-md text-muted opacity-60 hover:bg-surface-2 hover:text-fg group-hover:opacity-100"
          >
            <EllipsisVertical className="size-4" />
          </button>
        </>
      )}
    </div>
  );
  if (!isFolder) return row;
  return (
    <DroppableFolder folderId={item.id} chainIds={chainIds} readOnly={isTreeLocked(item)} className="rounded-md">
      {row}
    </DroppableFolder>
  );
});
