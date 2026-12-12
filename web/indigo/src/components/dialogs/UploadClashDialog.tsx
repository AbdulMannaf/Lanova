import { useState } from 'react';
import { CopyCheck, CopyPlus, FolderInput, Replace, SkipForward, Trash2, TriangleExclamationPoint, Upload } from 'lucide-react';
import { Modal } from '../common/Modal';
import { Button, Input, Switch } from '../common/ui';
import type { DialogRequest } from '../../stores/dialogStore';
import { formatBytes, splitName, validateName } from '../../utils/files';
import { formatDate } from '../../utils/format';
import { useT } from '../../i18n';

type R = Extract<DialogRequest, { type: 'uploadClash' }>;

/**
 * One name clash while uploading. Files: replace, keep both (under a new name) or skip. Folders:
 * merge, rename or skip. Exact copies: skip or upload anyway. Closing cancels the whole upload.
 */
export function UploadClashDialog({ r }: { r: R }) {
  const { t } = useT();
  const [name, setName] = useState(r.suggestion);
  const [all, setAll] = useState(false);
  const same = r.kind === 'same';
  const op = r.op ?? 'upload';
  const k = (key: string) => (op === 'upload' ? `dialogs.uploadClash.${key}` : `dialogs.uploadClash.${op}.${key}`);
  const taken = new Set(r.taken.map((n) => n.toLowerCase()));
  const v = name.trim();
  const nameError = same || all ? null : validateName(v) ?? (taken.has(v.toLowerCase()) ? t('dialogs.uploadClash.nameTaken') : null);
  const pick = (action: 'replace' | 'rename' | 'skip' | 'merge' | 'upload' | 'trashSource') => r.resolve({ action, name: action === 'rename' && !all ? v : undefined, all });
  const ex = r.existing;
  const icon = same ? <CopyCheck className="size-4" /> : <TriangleExclamationPoint className="size-4" />;
  return (
    <Modal
      title={t(`dialogs.uploadClash.title.${r.kind}`, { name: r.name })}
      icon={<div className="flex size-8 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--c-warning)_15%,transparent)] text-warning">{icon}</div>}
      description={t(same ? k('description.same') : `dialogs.uploadClash.description.${r.kind}`, { folder: r.folder })}
      onClose={() => r.resolve(null)}
      onSubmit={() => (same ? pick('skip') : r.kind === 'folder' && r.canMerge ? pick('merge') : !nameError && pick('rename'))}
      size="md"
      footer={
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          <Button variant="ghost" className="mr-auto" onClick={() => r.resolve(null)}>
            {t(k('cancelUpload'))}
          </Button>
          {same ? (
            <>
              {op === 'move' && (
                <Button variant="outline" icon={<Trash2 className="size-3.5" />} title={t('dialogs.uploadClash.move.trashSourceHint')} onClick={() => pick('trashSource')}>
                  {t('dialogs.uploadClash.move.trashSource')}
                </Button>
              )}
              <Button icon={<Upload className="size-3.5" />} onClick={() => pick('upload')}>{t(k('uploadAnyway'))}</Button>
              <Button type="submit" variant="primary" icon={<SkipForward className="size-3.5" />}>{t('dialogs.uploadClash.skip')}</Button>
            </>
          ) : (
            <>
              <Button icon={<SkipForward className="size-3.5" />} onClick={() => pick('skip')}>{t('dialogs.uploadClash.skip')}</Button>
              {r.kind === 'file' && r.canReplace && (
                <Button variant="outline" className="text-danger" icon={<Replace className="size-3.5" />} title={t('dialogs.uploadClash.replaceHint')} onClick={() => pick('replace')}>
                  {t('dialogs.uploadClash.replace')}
                </Button>
              )}
              {r.kind === 'folder' && r.canMerge && (
                <Button icon={<CopyPlus className="size-3.5" />} disabled={!!nameError} onClick={() => !nameError && pick('rename')}>
                  {t('dialogs.uploadClash.rename')}
                </Button>
              )}
              {r.kind === 'folder' && r.canMerge ? (
                <Button type="submit" variant="primary" icon={<FolderInput className="size-3.5" />}>{t('dialogs.uploadClash.merge')}</Button>
              ) : (
                <Button type="submit" variant="primary" icon={<CopyPlus className="size-3.5" />} disabled={!!nameError}>
                  {t(r.kind === 'file' ? 'dialogs.uploadClash.keepBoth' : 'dialogs.uploadClash.rename')}
                </Button>
              )}
            </>
          )}
        </div>
      }
    >
      <dl className="mb-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-md border border-line px-3 py-2 text-[12.5px]">
        <dt className="text-faint">{t('dialogs.uploadClash.existing')}</dt>
        <dd className="break-words [overflow-wrap:anywhere]">
          {ex.name}
          <span className="text-muted"> · {ex.type === 'folder' ? t('dialogs.uploadClash.folder') : formatBytes(ex.size)} · {formatDate(ex.modifiedAt, true)}</span>
        </dd>
        {r.incomingSize !== undefined && (
          <>
            <dt className="text-faint">{t(k('incoming'))}</dt>
            <dd className="break-words [overflow-wrap:anywhere]">
              {r.name}
              <span className="text-muted"> · {formatBytes(r.incomingSize)}</span>
            </dd>
          </>
        )}
      </dl>
      {r.kind === 'folder' && r.canMerge && <p className="mb-3 text-[12.5px] text-muted">{t('dialogs.uploadClash.mergeHint')}</p>}
      {!same && !all && (
        <div className="mb-3">
          <label htmlFor="upload-clash-name" className="mb-1 block text-[12.5px] font-medium text-muted">
            {t(r.kind === 'file' ? k('keepBothName') : k('renameName'))}
          </label>
          <Input
            id="upload-clash-name"
            value={name}
            aria-invalid={!!nameError}
            onChange={(e) => setName(e.target.value)}
            onFocus={(e) => e.currentTarget.setSelectionRange(0, r.kind === 'file' ? splitName(e.currentTarget.value)[0].length : e.currentTarget.value.length)}
            className="w-full"
          />
          {nameError && <p className="mt-1 text-[12px] text-danger">{nameError}</p>}
        </div>
      )}
      {r.remaining > 0 && (
        <div className="flex items-start gap-3 rounded-md border border-line px-3 py-2">
          <span className="min-w-0 flex-1">
            <span className="block text-[12.5px] font-medium">{t(`dialogs.uploadClash.all.${r.kind}`, { count: r.remaining })}</span>
            {!same && <span className="block text-[12px] text-muted">{t('dialogs.uploadClash.allHint')}</span>}
          </span>
          <Switch checked={all} onChange={setAll} label={t(`dialogs.uploadClash.all.${r.kind}`, { count: r.remaining })} />
        </div>
      )}
    </Modal>
  );
}
