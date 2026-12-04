import { ArrowDown, ArrowUp } from 'lucide-react';
import { FileRow, LIST_COLS, LIST_COLS_LOC } from './FileRow';
import type { CollectionProps } from './FileGrid';
import type { SortDirection, SortField } from '../../types';
import { cn } from '../../utils/format';
import { useT } from '../../i18n';

interface ListProps extends CollectionProps {
  sortField?: SortField;
  sortDir?: SortDirection;
  onSort?: (f: SortField) => void;
  showLocation?: boolean;
}

function Header({ field, label, sortField, sortDir, onSort, className }: { field?: SortField; label: string; sortField?: SortField; sortDir?: SortDirection; onSort?: (f: SortField) => void; className?: string }) {
  const { t } = useT();
  const active = field && sortField === field;
  if (!field || !onSort) return <span className={cn('text-[11.5px] font-medium text-faint', className)}>{label}</span>;
  return (
    <button type="button" onClick={() => onSort(field)} className={cn('inline-flex items-center gap-1 text-[11.5px] font-medium transition-colors hover:text-fg', active ? 'text-fg' : 'text-faint', className)} aria-label={t('files.list.sortBy', { label })}>
      {label}
      {active && (sortDir === 'asc' ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
    </button>
  );
}

export function FileList({ items, panel, selected, focusedId, flashIds, cutIds, chainIds, onEvent, getItems, compact, sortField, sortDir, onSort, showLocation }: ListProps) {
  const { t } = useT();
  return (
    <div role="grid" aria-multiselectable>
      {!compact && (
        <div className={cn('sticky top-0 z-[2] mb-1 grid h-8 items-center gap-3 border-b border-line bg-surface/95 px-2 backdrop-blur', showLocation ? LIST_COLS_LOC : LIST_COLS)}>
          <Header field="name" label={t('files.list.name')} sortField={sortField} sortDir={sortDir} onSort={onSort} className="pl-6" />
          <Header field={showLocation ? undefined : 'type'} label={showLocation ? t('files.list.location') : t('files.list.type')} sortField={sortField} sortDir={sortDir} onSort={onSort} className="max-md:hidden" />
          <Header field="size" label={t('files.list.size')} sortField={sortField} sortDir={sortDir} onSort={onSort} className="justify-self-end max-sm:hidden" />
          <Header field="modifiedAt" label={t('files.list.modified')} sortField={sortField} sortDir={sortDir} onSort={onSort} className="max-md:hidden" />
          <span className="text-right text-[11.5px] font-medium text-faint">{t('files.list.actions')}</span>
        </div>
      )}
      <div className="flex flex-col gap-px">
        {items.map((it) => (
          <FileRow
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
            showLocation={showLocation}
          />
        ))}
      </div>
    </div>
  );
}
