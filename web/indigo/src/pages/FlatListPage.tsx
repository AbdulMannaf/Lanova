import { useMemo, useState, type ReactNode } from 'react';
import { LayoutGrid, List, Search } from 'lucide-react';
import type { FileItem, SortField, SortDirection } from '../types';
import type { QueryState } from '../hooks/useServiceQuery';
import { FileBrowser } from '../components/files/FileBrowser';
import { SelectionBar } from '../components/files/FileToolbar';
import { IconButton, Input, PageHeader } from '../components/common/ui';
import { useBrowser } from '../stores/browserStore';
import { useUi } from '../stores/uiStore';
import { sortItems } from '../utils/files';
import { useT } from '../i18n';

/**
 * Shared layout for Recent / Starred / Recent Folders flat lists, like the Trash page: actions
 * (Clear list) beside the title, then the name filter across the row with the view toggle on the
 * right. Reuses FileBrowser.
 */
export function FlatListPage({ title, description, icon, query, empty, defaultSort = 'name', keepOrder, extraActions }: { title: string; description: string; icon: ReactNode; query: QueryState<FileItem[]>; empty: ReactNode; defaultSort?: SortField; keepOrder?: boolean; extraActions?: ReactNode }) {
  const { t } = useT();
  const viewMode = useUi((s) => s.viewMode);
  const setUi = useUi((s) => s.set);
  const selectedIds = useBrowser((s) => s.main.selectedIds);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<{ f: SortField; d: SortDirection } | null>(keepOrder ? null : { f: defaultSort, d: defaultSort === 'name' ? 'asc' : 'desc' });
  const items = useMemo(() => {
    const list = (query.data ?? []).filter((i) => !q || i.name.toLowerCase().includes(q.toLowerCase()));
    return sort ? sortItems(list, sort.f, sort.d) : list;
  }, [query.data, q, sort]);
  const sel = useMemo(() => items.filter((i) => selectedIds.includes(i.id)), [items, selectedIds]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        icon={icon}
        title={title}
        description={t('pages.flatList.description', { description, count: query.data?.length ?? 0 })}
        actions={extraActions}
      />
      <div className="flex items-center gap-2 px-4 pt-3 md:px-6">
        <Input icon={<Search className="size-3.5" />} placeholder={t('pages.flatList.filterPlaceholder')} value={q} onChange={(e) => setQ(e.target.value)} className="min-w-0 flex-1 sm:max-w-sm" aria-label={t('pages.flatList.filter')} />
        <div className="ml-auto flex shrink-0 items-center rounded-md border border-line p-0.5" role="group" aria-label={t('pages.common.viewMode')}>
          <IconButton size="sm" label={t('pages.common.gridView')} active={viewMode === 'grid'} onClick={() => setUi({ viewMode: 'grid' })} className="size-6">
            <LayoutGrid className="size-3.5" />
          </IconButton>
          <IconButton size="sm" label={t('pages.common.listView')} active={viewMode === 'list'} onClick={() => setUi({ viewMode: 'list' })} className="size-6">
            <List className="size-3.5" />
          </IconButton>
        </div>
      </div>
      <SelectionBar items={sel} onClear={() => useBrowser.getState().clearSelection('main')} />
      <FileBrowser
        panel="main"
        items={items}
        loading={query.loading}
        error={query.error}
        onRetry={query.refetch}
        viewMode={viewMode}
        onViewMode={(v) => setUi({ viewMode: v })}
        folderId={undefined}
        chainIds={[]}
        showLocation
        sortField={sort?.f}
        sortDir={sort?.d}
        onSort={(f) => setSort((s) => (s?.f === f ? { f, d: s.d === 'asc' ? 'desc' : 'asc' } : { f, d: f === 'name' ? 'asc' : 'desc' }))}
        emptyState={empty}
      />
    </div>
  );
}
