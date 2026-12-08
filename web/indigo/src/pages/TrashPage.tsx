import { useMemo, useState } from 'react';
import type { FileItem } from '../types';
import { TrashFolderDialog } from '../components/files/TrashFolderDialog';
import { Eye, LayoutGrid, List, RotateCcw, Search, Trash, TriangleExclamationPoint, X } from 'lucide-react';
import { useUi } from '../stores/uiStore';
import { fileService } from '../services';
import { useServiceQuery } from '../hooks/useServiceQuery';
import { fileActions, canWrite } from '../hooks/fileActions';
import { Button, Card, EmptyState, ErrorState, IconButton, LoadingState, PageHeader } from '../components/common/ui';
import { FileIcon, Thumbnail } from '../components/files/FileIcon';
import { formatBytes, isPreviewable } from '../utils/files';
import { cn, formatDate, relativeTime } from '../utils/format';
import { useT } from '../i18n';

export default function TrashPage() {
  const { t } = useT();
  const q = useServiceQuery(() => fileService.getTrashFiles(), [], ['files']);
  const all = q.data ?? [];
  const [query, setQuery] = useState('');
  const viewMode = useUi((s) => s.viewMode);
  const setUi = useUi((s) => s.set);
  const items = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? all.filter((i) => i.name.toLowerCase().includes(needle) || (i.location ?? '').toLowerCase().includes(needle)) : all;
  }, [all, query]);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const selected = useMemo(() => items.filter((i) => sel.has(i.id)), [items, sel]);
  const canRestore = canWrite('files.restore');
  const canPurge = canWrite('files.deletePermanent');
  const [folder, setFolder] = useState<FileItem | null>(null);
  /** Folders open read-only in a dialog; files in the preview. */
  const look = (i: FileItem) => (i.type === 'folder' ? setFolder(i) : fileActions.preview(i, items.filter((x) => x.type === 'file'), 'trash'));
  const toggle = (id: string) => setSel((s) => {
    const n = new Set(s);
    n.has(id) ? n.delete(id) : n.add(id);
    return n;
  });

  const empty2 = () => fileActions.emptyTrash(all.length);
  const totalBytes = all.reduce((n, i) => n + (i.size || 0), 0);


  return (
    <div className="pb-8">
      <PageHeader
        icon={<Trash className="size-4" />}
        title={t('pages.trash.title')}
        description={t('pages.trash.summary', { count: all.length, size: formatBytes(totalBytes) })}
        actions={
          <>
            {selected.length > 0 && (
              <>
                <Button icon={<RotateCcw className="size-3.5" />} disabled={!canRestore} onClick={() => fileActions.restore(selected).then(() => setSel(new Set()))}>{t('pages.trash.restoreCount', { count: selected.length })}</Button>
                <Button variant="outline" icon={<X className="size-3.5" />} disabled={!canPurge} onClick={() => fileActions.deletePermanently(selected).then(() => setSel(new Set()))} className="text-danger">{t('pages.trash.deleteCount', { count: selected.length })}</Button>
              </>
            )}
            <Button variant="danger" icon={<Trash className="size-3.5" />} disabled={!all.length || !canPurge} onClick={() => void empty2()}>{t('pages.trash.emptyTrash')}</Button>
          </>
        }
      />
      <div className="p-4 md:p-6">
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-warning/30 bg-[color-mix(in_srgb,var(--c-warning)_8%,transparent)] px-3 py-2 text-[12.5px] text-muted">
          <TriangleExclamationPoint className="size-4 shrink-0 text-warning" />
          {t('pages.trash.warning')}
        </div>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="relative flex min-w-[180px] flex-1 items-center">
            <Search className="pointer-events-none absolute left-2.5 size-3.5 text-faint" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
              placeholder={t('pages.trash.searchPlaceholder')}
              aria-label={t('pages.trash.searchLabel')}
              className="h-8 w-full rounded-md border border-line bg-surface pr-8 pl-8 text-[13px] outline-none placeholder:text-faint focus:border-accent focus:ring-2 focus:ring-accent-soft"
            />
            {query && (
              <IconButton size="sm" label={t('pages.trash.clearSearch')} onClick={() => setQuery('')} className="absolute right-1 size-6">
                <X className="size-3.5" />
              </IconButton>
            )}
          </div>
          {query && <span className="text-[12px] text-muted">{t('pages.trash.shownOf', { shown: items.length, total: all.length })}</span>}
          {viewMode === 'grid' && items.length > 0 && (
            <label className="flex items-center gap-1.5 text-[12.5px] text-muted">
              <input type="checkbox" checked={items.every((i) => sel.has(i.id))} onChange={(e) => setSel(e.target.checked ? new Set(items.map((i) => i.id)) : new Set())} className="accent-[var(--c-accent)]" />
              {t('pages.trash.selectAll')}
            </label>
          )}
          <div className="flex items-center rounded-md border border-line p-0.5" role="group" aria-label={t('pages.common.viewMode')}>
            <IconButton size="sm" label={t('pages.common.gridView')} active={viewMode === 'grid'} onClick={() => setUi({ viewMode: 'grid' })} className="size-6">
              <LayoutGrid className="size-3.5" />
            </IconButton>
            <IconButton size="sm" label={t('pages.common.listView')} active={viewMode === 'list'} onClick={() => setUi({ viewMode: 'list' })} className="size-6">
              <List className="size-3.5" />
            </IconButton>
          </div>
        </div>
        <Card className="overflow-hidden">
          {q.initialLoading ? (
            <LoadingState />
          ) : q.error ? (
            <ErrorState message={q.error} onRetry={q.refetch} />
          ) : !all.length ? (
            <EmptyState icon={<Trash className="size-5" />} title={t('pages.trash.emptyTitle')} description={t('pages.trash.emptyDescription')} />
          ) : !items.length ? (
            <EmptyState icon={<Search className="size-5" />} title={t('pages.trash.noMatchTitle')} description={t('pages.trash.noMatchDescription', { query })} action={<Button onClick={() => setQuery('')}>{t('pages.trash.clearSearch')}</Button>} />
          ) : viewMode === 'grid' ? (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3 p-3 sm:grid-cols-[repeat(auto-fill,minmax(180px,1fr))]">
              {items.map((i) => (
                <div
                  key={i.id}
                  onClick={() => toggle(i.id)}
                  onDoubleClick={() => look(i)}
                  className={cn('group relative flex cursor-default flex-col overflow-hidden rounded-lg border bg-surface transition-colors', sel.has(i.id) ? 'border-accent bg-accent-soft ring-1 ring-accent' : 'border-line hover:border-line-strong hover:bg-surface-2')}
                >
                  <div className="relative aspect-[16/11] w-full overflow-hidden border-b border-line/70 bg-surface-2">
                    <Thumbnail item={i} className="h-full w-full opacity-80" iconClass="size-10" />
                    <input
                      type="checkbox"
                      aria-label={t('pages.trash.selectItem', { name: i.name })}
                      checked={sel.has(i.id)}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => toggle(i.id)}
                      className="absolute top-2 left-2 size-4 accent-[var(--c-accent)]"
                    />
                  </div>
                  <div className="min-w-0 px-2.5 py-2">
                    <div className="flex items-center gap-2">
                      <FileIcon item={i} className="size-4" />
                      <p className="truncate text-[13px] font-medium" title={i.name}>{i.name}</p>
                    </div>
                    <p className="mt-0.5 truncate text-[11.5px] text-muted" title={i.location}>{i.location}</p>
                    <p className="truncate text-[11.5px] text-faint" title={formatDate(i.trashedAt, true)}>
                      {i.type === 'folder' ? (i.itemCount === undefined ? '—' : t('pages.common.itemCount', { count: i.itemCount })) : formatBytes(i.size)} · {i.trashedAt ? relativeTime(i.trashedAt) : '—'}
                    </p>
                  </div>
                  <div className="flex items-center justify-between border-t border-line/70 px-1.5 py-1" onClick={(e) => e.stopPropagation()}>
                    <Button size="sm" variant="ghost" icon={<RotateCcw className="size-3.5" />} disabled={!canRestore} onClick={() => fileActions.restore([i])}>{t('pages.trash.restore')}</Button>
                    {(i.type === 'folder' || isPreviewable(i)) && (
                      <IconButton size="sm" label={t('pages.trash.preview', { name: i.name })} onClick={() => look(i)} className="ml-auto">
                        <Eye className="size-4" />
                      </IconButton>
                    )}
                    <IconButton size="sm" label={t('pages.trash.deletePermanently')} disabled={!canPurge} onClick={() => fileActions.deletePermanently([i])} className="hover:text-danger">
                      <X className="size-4" />
                    </IconButton>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-[13px]">
                <thead>
                  <tr className="border-b border-line text-left text-[11.5px] text-faint">
                    <th className="w-10 px-4 py-2.5">
                      <input type="checkbox" aria-label={t('pages.trash.selectAll')} checked={items.length > 0 && items.every((i) => sel.has(i.id))} onChange={(e) => setSel(e.target.checked ? new Set(items.map((i) => i.id)) : new Set())} className="accent-[var(--c-accent)]" />
                    </th>
                    <th className="px-2 py-2.5 font-medium">{t('pages.trash.col.name')}</th>
                    <th className="px-3 py-2.5 font-medium">{t('pages.trash.col.location')}</th>
                    <th className="px-3 py-2.5 font-medium">{t('pages.trash.col.size')}</th>
                    <th className="px-3 py-2.5 font-medium">{t('pages.trash.col.deleted')}</th>
                    <th className="px-4 py-2.5 text-right font-medium">{t('pages.common.actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {items.map((i) => (
                    <tr key={i.id} className={cn('hover:bg-hover/60', sel.has(i.id) && 'bg-accent-soft')} onClick={() => toggle(i.id)} onDoubleClick={() => look(i)}>
                      <td className="px-4 py-2.5" onClick={(e) => e.stopPropagation()}>
                        <input type="checkbox" aria-label={t('pages.trash.selectItem', { name: i.name })} checked={sel.has(i.id)} onChange={() => toggle(i.id)} className="accent-[var(--c-accent)]" />
                      </td>
                      <td className="px-2 py-2.5">
                        <div className="flex items-center gap-2.5">
                          <FileIcon item={i} className="size-[18px]" />
                          <span className="truncate">{i.name}</span>
                        </div>
                      </td>
                      <td className="max-w-[260px] truncate px-3 py-2.5 text-muted" title={i.location}>{i.location}</td>
                      <td className="px-3 py-2.5 text-muted tabular-nums">{i.type === 'folder' ? (i.itemCount === undefined ? '—' : t('pages.common.itemCount', { count: i.itemCount })) : formatBytes(i.size)}</td>
                      <td className="px-3 py-2.5 text-muted" title={formatDate(i.trashedAt, true)}>{i.trashedAt ? relativeTime(i.trashedAt) : '—'}</td>
                      <td className="px-4 py-2.5" onClick={(e) => e.stopPropagation()}>
                        <div className="flex justify-end gap-1">
                          <Button size="sm" variant="ghost" icon={<RotateCcw className="size-3.5" />} disabled={!canRestore} onClick={() => fileActions.restore([i])}>{t('pages.trash.restore')}</Button>
                          {(i.type === 'folder' || isPreviewable(i)) && (
                          <IconButton size="sm" label={t('pages.trash.preview', { name: i.name })} onClick={() => look(i)}>
                            <Eye className="size-4" />
                          </IconButton>
                        )}
                        <IconButton size="sm" label={t('pages.trash.deletePermanently')} disabled={!canPurge} onClick={() => fileActions.deletePermanently([i])} className="hover:text-danger">
                            <X className="size-4" />
                          </IconButton>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
      {folder && <TrashFolderDialog folder={folder} onClose={() => setFolder(null)} />}
    </div>
  );
}
