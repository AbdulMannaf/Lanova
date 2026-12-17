import { useCan, isReadOnlyUser } from '../stores/authStore';
import { flushSync } from 'react-dom';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronsDownUp, ChevronsUpDown, SearchX } from 'lucide-react';
import { useLocation, useNavigationType, useSearchParams } from 'react-router-dom';
import { useBrowser } from '../stores/browserStore';
import { useUi } from '../stores/uiStore';
import { useFilteredItems, useFolderContents, useFolderPath } from '../hooks/useFiles';
import { useServiceQuery } from '../hooks/useServiceQuery';
import { fileService } from '../services';
import { fileActions } from '../hooks/fileActions';
import { FileBrowser } from '../components/files/FileBrowser';
import { FileToolbar, NavButtons, SelectionBar } from '../components/files/FileToolbar';
import { PathBar } from '../components/layout/PathBar';
import { Button, EmptyState, IconButton } from '../components/common/ui';
import { useT } from '../i18n';
import { isTreeLocked, protectedHint } from '../utils/permissions';
import { cn } from '../utils/format';
import { rememberFolder } from '../utils/recentFolders';

function useDebounced<T>(v: T, ms = 200) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

export default function FilesPage() {
  const { t } = useT();
  const main = useBrowser((s) => s.main);
  const mainEntries = useBrowser((s) => s.mainEntries);
  const mainIdx = useBrowser((s) => s.mainIdx);
  const { navigate, back, forward, clearSelection, setSelection, syncMainFromUrl } = useBrowser.getState();
  const ui = useUi();
  useCan(); // re-render when permissions change
  // The URL (#/files?folder=<id>) is the source of truth for the main browser's folder.
  const [params] = useSearchParams();
  const [pathEditing, setPathEditing] = useState(false);
  const location = useLocation();
  const navType = useNavigationType();
  const folderId = params.get('folder') || null;
  useEffect(() => {
    syncMainFromUrl(folderId, navType);
    // location.key changes for every history entry, including re-visits of the same folder.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key, folderId]);
  const contents = useFolderContents(folderId);
  const path = useFolderPath(folderId);
  // Recently visited folders (this browser): the open folder once its path has loaded.
  const opened = path.data?.[path.data.length - 1];
  useEffect(() => {
    if (folderId && opened?.id === folderId) rememberFolder('visited', opened);
  }, [folderId, opened]);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const query = useDebounced(ui.search.trim());
  const searching = query.length > 0;
  const search = useServiceQuery(
    () => (searching ? fileService.searchFiles(query, { folderId, global: ui.globalSearch, kinds: ui.kindFilter, date: ui.dateFilter }) : Promise.resolve([])),
    [query, folderId, ui.globalSearch, ui.kindFilter, ui.dateFilter],
    searching ? ['files'] : [],
  );

  // A folder id from the URL that doesn't exist (or isn't allowed) fails both queries; the hooks keep
  // the previous folder's data, so don't show it as if it were this folder.
  const notFound = !!contents.error && (!contents.data || !!path.error);
  const source = searching ? search.data : notFound ? [] : contents.data;
  const items = useFilteredItems(source, { query: '', kinds: ui.kindFilter, date: ui.dateFilter, sortField: ui.sortField, sortDir: ui.sortDir });

  const pathItems = notFound ? [] : path.data ?? [];
  const folder = pathItems[pathItems.length - 1] ?? null;
  const chainIds = useMemo(() => pathItems.map((p) => p.id), [pathItems]);
  const readOnly = isReadOnlyUser() || pathItems.some(isTreeLocked);
  const lockHint = protectedHint(pathItems.filter((p) => p.protected === 'tree'));
  const title = folder?.name ?? t('pages.files.home');
  const all = notFound ? [] : contents.data ?? [];
  const counts = { files: all.filter((i) => i.type === 'file').length, folders: all.filter((i) => i.type === 'folder').length, shown: items.length };
  const selectedItems = useMemo(() => {
    const s = new Set(main.selectedIds);
    return items.filter((i) => s.has(i.id));
  }, [items, main.selectedIds]);

  const goUp = useCallback(() => folder && navigate('main', folder.parentId), [folder, navigate]);

  // Page-level shortcuts: history navigation and search focus (shows the actions area if hidden).
  useEffect(() => {
    const focusSearch = () => {
      if (useUi.getState().toolbarCollapsed) flushSync(() => useUi.getState().set({ toolbarCollapsed: false }));
      searchRef.current?.focus();
    };
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).closest('input, textarea, select, [role=dialog]');
      if (useBrowser.getState().activePanel !== 'main' && !e.ctrlKey) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        focusSearch();
        searchRef.current?.select();
      } else if (typing) return;
      else if (e.key === '/') {
        e.preventDefault();
        focusSearch();
      } else if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        back('main');
      } else if (e.altKey && e.key === 'ArrowRight') {
        e.preventDefault();
        forward('main');
      } else if ((e.altKey && e.key === 'ArrowUp') || (e.key === 'Backspace' && !e.metaKey)) {
        e.preventDefault();
        goUp();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'u') {
        e.preventDefault();
        fileInput.current?.click();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [back, forward, goUp]);


  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-1 border-b border-line px-2 py-1.5 md:px-3">
        <div className={cn('flex items-center gap-1', pathEditing && 'max-sm:hidden')}>
        <NavButtons
          canBack={mainEntries[mainIdx - 1] !== undefined}
          canForward={mainEntries[mainIdx + 1] !== undefined}
          canUp={folderId !== null}
          onBack={() => back('main')}
          onForward={() => forward('main')}
          onUp={goUp}
        />
        <div className="mx-1 h-4 w-px bg-line" />
        </div>
        <PathBar path={pathItems} folderId={folderId} onNavigate={(id) => navigate('main', id)} onEditingChange={setPathEditing} />
        <IconButton
          size="sm"
          label={ui.toolbarCollapsed ? t('files.toolbar.expand') : t('files.toolbar.collapse')}
          aria-expanded={!ui.toolbarCollapsed}
          aria-controls="files-actions"
          onClick={() => ui.set({ toolbarCollapsed: !ui.toolbarCollapsed })}
          className={cn('relative', pathEditing && 'max-sm:hidden')}
        >
          {ui.toolbarCollapsed ? <ChevronsUpDown className="size-4" /> : <ChevronsDownUp className="size-4" />}
          {/* A hidden search or filter still limits the list. */}
          {ui.toolbarCollapsed && (ui.search || ui.kindFilter.length > 0 || ui.dateFilter !== 'any') && <span className="absolute top-0.5 right-0.5 size-2 rounded-full bg-accent" />}
        </IconButton>
      </div>
      <div id="files-actions" hidden={ui.toolbarCollapsed}>
      <FileToolbar
        ref={searchRef}
        title={title}
        count={counts}
        folder={folder}
        folderId={folderId}
        readOnly={readOnly}
        lockHint={lockHint}
        searchActive={searching}
        onUpload={() => fileInput.current?.click()}
        onUploadFolder={() => folderInput.current?.click()}
        onRefresh={contents.refetch}
        onSelectAll={() => setSelection('main', items.map((i) => i.id))}
        allItems={items}
      />
      </div>
      <SelectionBar items={selectedItems} onClear={() => clearSelection('main')} readOnly={readOnly} />
      <FileBrowser
        panel="main"
        items={items}
        loading={searching ? search.loading : contents.loading}
        error={notFound ? contents.error : searching ? search.error : null}
        onRetry={notFound ? () => navigate('main', null) : search.refetch}
        retryLabel={notFound ? t('pages.files.goHome') : undefined}
        viewMode={ui.viewMode}
        onViewMode={(v) => ui.set({ viewMode: v })}
        folderId={searching ? undefined : folderId}
        chainIds={chainIds}
        readOnly={readOnly}
        lockHint={lockHint}
        showLocation={searching}
        sortField={ui.sortField}
        sortDir={ui.sortDir}
        onSort={ui.toggleSort}
        onUpload={() => fileInput.current?.click()}
        onUploadFolder={() => folderInput.current?.click()}
        onRefresh={contents.refetch}
        dropName={title}
        emptyState={
          searching ? (
            <EmptyState icon={<SearchX className="size-5" />} title={t('pages.files.noResults', { query })} description={ui.globalSearch ? t('pages.files.tryDifferent') : t('pages.files.trySearchAll')} action={!ui.globalSearch && <Button onClick={() => ui.set({ globalSearch: true })}>{t('pages.files.searchAll')}</Button>} />
          ) : ui.kindFilter.length || ui.dateFilter !== 'any' ? (
            <EmptyState title={t('pages.files.noFilterMatch')} action={<Button onClick={() => ui.set({ kindFilter: [], dateFilter: 'any' })}>{t('pages.files.clearFilters')}</Button>} />
          ) : undefined
        }
      />
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          void fileActions.upload(files, folderId, false, true);
        }}
      />
      <input
        ref={folderInput}
        type="file"
        multiple
        hidden
        // @ts-expect-error non-standard but widely supported folder picker
        webkitdirectory=""
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          void fileActions.upload(files, folderId, true, true);
        }}
      />
    </div>
  );
}
