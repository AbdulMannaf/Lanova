/**
 * Read-only look inside a trashed folder (GET /trash/{id}/children): browse its subfolders and
 * preview its files, without restoring anything. Restore and delete stay on the whole folder.
 */
import { useState } from 'react';
import { ChevronRight, FolderOpen, House } from 'lucide-react';
import { Modal } from '../common/Modal';
import { Button, EmptyState, ErrorState, LoadingState } from '../common/ui';
import { FileIcon } from './FileIcon';
import { fileService } from '../../services';
import { useServiceQuery } from '../../hooks/useServiceQuery';
import { fileActions } from '../../hooks/fileActions';
import { formatBytes, isPreviewable } from '../../utils/files';
import { formatDate } from '../../utils/format';
import { useT } from '../../i18n';
import type { FileItem } from '../../types';

export function TrashFolderDialog({ folder, onClose }: { folder: FileItem; onClose: () => void }) {
  const { t } = useT();
  const [path, setPath] = useState<FileItem[]>([folder]);
  const here = path[path.length - 1];
  const q = useServiceQuery(() => fileService.getTrashChildren(here.id), [here.id]);
  const items = q.data ?? [];
  const files = items.filter((i) => i.type === 'file');

  return (
    <Modal
      title={t('pages.trash.folderTitle', { name: folder.name })}
      description={t('pages.trash.folderHint')}
      onClose={onClose}
      size="lg"
      footer={<Button onClick={onClose}>{t('common.actions.close')}</Button>}
    >
      <nav aria-label={t('layout.breadcrumbs.label')} className="-mt-1 mb-2 flex min-w-0 flex-wrap items-center gap-0.5 text-[12.5px]">
        {path.map((p, i) => (
          <span key={p.id} className="flex min-w-0 items-center gap-0.5">
            {i > 0 && <ChevronRight className="size-3.5 shrink-0 text-faint" />}
            <button type="button" onClick={() => setPath(path.slice(0, i + 1))} aria-current={i === path.length - 1 ? 'page' : undefined} className="flex min-w-0 items-center gap-1 rounded px-1.5 py-0.5 text-muted hover:bg-hover hover:text-fg aria-[current=page]:font-medium aria-[current=page]:text-fg">
              {i === 0 && <House className="size-3.5 shrink-0" />}
              <span className="max-w-[180px] truncate">{p.name}</span>
            </button>
          </span>
        ))}
      </nav>
      <div className="max-h-[min(55vh,440px)] overflow-auto rounded-md border border-line">
        {q.error ? (
          <ErrorState message={q.error} onRetry={q.refetch} />
        ) : q.initialLoading ? (
          <LoadingState />
        ) : !items.length ? (
          <EmptyState icon={<FolderOpen className="size-5" />} title={t('pages.trash.folderEmpty')} />
        ) : (
          <ul className="divide-y divide-line" role="list">
            {items.map((i) => {
              const open = () => (i.type === 'folder' ? setPath([...path, i]) : fileActions.preview(i, files));
              const canOpen = i.type === 'folder' || isPreviewable(i);
              return (
                <li key={i.id}>
                  <button type="button" disabled={!canOpen} onClick={open} className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-hover disabled:cursor-default disabled:hover:bg-transparent">
                    <FileIcon item={i} className="size-[18px] shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium">{i.name}</span>
                      <span className="block truncate text-[11.5px] text-faint tabular-nums">
                        {i.type === 'folder' ? t('pages.trash.openFolder') : formatBytes(i.size)} · {formatDate(i.modifiedAt, true)}
                      </span>
                    </span>
                    {i.type === 'folder' && <ChevronRight className="size-4 shrink-0 text-faint" />}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Modal>
  );
}
