import { FileCard, type ItemHandler } from './FileCard';
import type { FileItem, PanelId } from '../../types';
import { cn } from '../../utils/format';

export interface CollectionProps {
  items: FileItem[];
  panel: PanelId;
  selected: Set<string>;
  focusedId: string | null;
  flashIds: Set<string>;
  cutIds: Set<string>;
  chainIds: string[];
  onEvent: ItemHandler;
  getItems: (ids: string[]) => FileItem[];
  compact?: boolean;
}

export function FileGrid({ items, panel, selected, focusedId, flashIds, cutIds, chainIds, onEvent, getItems, compact }: CollectionProps) {
  return (
    <div
      role="listbox"
      aria-multiselectable
      data-grid
      className={cn('grid gap-2.5', compact ? 'grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-2' : 'grid-cols-[repeat(auto-fill,minmax(150px,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(172px,1fr))]')}
    >
      {items.map((it) => (
        <FileCard
          key={it.id}
          item={it}
          panel={panel}
          selected={selected.has(it.id)}
          focused={focusedId === it.id}
          flash={flashIds.has(it.id)}
          cut={cutIds.has(it.id)}
          chainIds={chainIds}
          onEvent={onEvent}
          getItems={getItems}
          compact={compact}
        />
      ))}
    </div>
  );
}
