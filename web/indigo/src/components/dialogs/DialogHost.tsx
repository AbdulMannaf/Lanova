import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { useUi } from '../../stores/uiStore';
import { useLocation } from 'react-router-dom';
import { ChevronRight, Copy, CopyPlus, FolderPlus, Pencil, FileWarning, Folder, FolderLock, History, House, Info, Link2, Replace, TriangleExclamationPoint } from 'lucide-react';
import { useDialogs, type DialogRequest } from '../../stores/dialogStore';
import { Modal } from '../common/Modal';
import { BulkRenameDialog } from './BulkRenameDialog';
import { UploadClashDialog } from './UploadClashDialog';
import { LargeScanDialog } from './LargeScanDialog';
import { Badge, Button, Input, Kbd, Select, LoadingState } from '../common/ui';
import { fileService, shareService, USE_MOCK_API } from '../../services';
import { useServiceQuery } from '../../hooks/useServiceQuery';
import type { ArchiveFormat, CompressLevel, DuplicateMode, FileItem, FolderSummary, SharePermission } from '../../types';
import { FileIcon } from '../files/FileIcon';
import { formatBytes, splitName, typeLabel, validateName } from '../../utils/files';
import { can } from '../../stores/authStore';
import { dialogs } from '../../stores/dialogStore';
import { copyText, cn, formatDate } from '../../utils/format';
import { loadFolderHistory, rememberFolder } from '../../utils/recentFolders';
import { toast } from '../../stores/toastStore';
import { ServiceError, errorMessage } from '../../services/errors';
import { useT } from '../../i18n';

type R<T extends DialogRequest['type']> = Extract<DialogRequest, { type: T }>;

/** Exact or visual duplicates? The scan then runs in the background. */
function DuplicatesDialog({ r }: { r: R<'duplicates'> }) {
  const { t } = useT();
  const [mode, setMode] = useState<DuplicateMode>('exact');
  return (
    <Modal
      title={t('duplicates.dialog.title')}
      description={t('duplicates.dialog.description', { name: r.name })}
      onClose={() => r.resolve(null)}
      onSubmit={() => r.resolve(mode)}
      footer={
        <>
          <Button onClick={() => r.resolve(null)}>{t('common.actions.cancel')}</Button>
          <Button type="submit" variant="primary" data-autofocus>{t('duplicates.dialog.start')}</Button>
        </>
      }
    >
      <div role="radiogroup" aria-label={t('duplicates.dialog.title')} className="grid gap-2">
        {(['exact', 'visual'] as const).map((m) => (
          <label key={m} className={cn('flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors', mode === m ? 'border-accent bg-accent-soft' : 'border-line hover:bg-hover')}>
            <input type="radio" name="duplicate-mode" checked={mode === m} onChange={() => setMode(m)} className="mt-0.5 accent-[var(--c-accent)]" />
            <span className="min-w-0">
              <span className="block text-[13px] font-medium">{t(`duplicates.mode.${m}.name`)}</span>
              <span className="block text-[12.5px] text-muted">{t(`duplicates.mode.${m}.description`)}</span>
            </span>
          </label>
        ))}
      </div>
    </Modal>
  );
}

function ConfirmDialog({ r }: { r: R<'confirm'> }) {
  const { t } = useT();
  return (
    <Modal
      title={r.title}
      icon={r.danger ? <div className="flex size-8 items-center justify-center rounded-full bg-danger-soft text-danger"><TriangleExclamationPoint className="size-4" /></div> : undefined}
      description={r.message}
      onClose={() => r.resolve(false)}
      onSubmit={() => r.resolve(true)}
      size="sm"
      footer={
        <>
          <Button onClick={() => r.resolve(false)}>{t('common.actions.cancel')}</Button>
          <Button type="submit" variant={r.danger ? 'danger' : 'primary'} data-autofocus>
            {r.confirmLabel ?? t('common.actions.confirm')}
          </Button>
        </>
      }
    >
      {r.detail && (
        <ul className="max-h-40 overflow-auto rounded-md border border-line bg-surface-2 p-2 text-[12.5px] text-muted">
          {r.detail.map((d, i) => (
            <li key={i} className="truncate py-0.5">
              {d}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

function AlertDialog({ r }: { r: R<'alert'> }) {
  const { t } = useT();
  return (
    <Modal
      title={r.title}
      icon={<div className="flex size-8 items-center justify-center rounded-full bg-danger-soft text-danger"><FileWarning className="size-4" /></div>}
      description={r.message}
      onClose={() => r.resolve(true)}
      onSubmit={() => r.resolve(true)}
      size="sm"
      footer={<Button type="submit" variant="primary" data-autofocus>{t('common.actions.ok')}</Button>}
    >
      {r.detail && (
        <ul className="max-h-48 list-disc overflow-auto rounded-md border border-line bg-surface-2 py-2 pr-2 pl-6 text-[12.5px] text-muted">
          {r.detail.map((d, i) => (
            <li key={i} className="py-0.5">{d}</li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

function PromptDialog({ r }: { r: R<'prompt'> }) {
  const { t } = useT();
  const [v, setV] = useState(r.initial);
  const [touched, setTouched] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const err = r.validate?.(v) ?? null;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    if (r.selectBaseName) el.setSelectionRange(0, splitName(r.initial)[0].length);
    else el.select();
  }, [r.initial, r.selectBaseName]);
  const submit = () => {
    setTouched(true);
    if (!err) r.resolve(v.trim());
  };
  return (
    <Modal
      title={r.title}
      onClose={() => r.resolve(null)}
      onSubmit={submit}
      submitDisabled={!!err && touched}
      size="sm"
      footer={
        <>
          <Button onClick={() => r.resolve(null)}>{t('common.actions.cancel')}</Button>
          <Button type="submit" variant="primary" disabled={!!err && touched}>
            {r.confirmLabel ?? t('common.actions.ok')}
          </Button>
        </>
      }
    >
      <label className="mb-1.5 block text-[12.5px] font-medium text-muted">{r.label}</label>
      <Input ref={ref} value={v} onChange={(e) => (setV(e.target.value), setTouched(true))} aria-invalid={!!err} />
      {err && touched && <p className="mt-1.5 text-[12px] text-danger">{err}</p>}
    </Modal>
  );
}

const ARCHIVE_EXT: Record<ArchiveFormat, string> = { zip: '.zip', tar: '.tar', tgz: '.tar.gz' };

/** Archive name and format for Compress; the extension follows the format. */
const COMPRESS_LEVELS: CompressLevel[] = ['store', 'fast', 'normal', 'max'];
const LEVEL_KEY = 'lanova.compressLevel';

function CompressDialog({ r }: { r: R<'compress'> }) {
  const { t } = useT();
  const [base, setBase] = useState(r.base);
  const [format, setFormat] = useState<ArchiveFormat>('zip');
  // The level chosen last time in this browser.
  const [level, setLevel] = useState<CompressLevel>(() => {
    const v = localStorage.getItem(LEVEL_KEY);
    return (COMPRESS_LEVELS as string[]).includes(v ?? '') ? (v as CompressLevel) : 'normal';
  });
  const [touched, setTouched] = useState(false);
  // Upload only: send the items as they are (the default) or packed into one archive.
  const [packed, setPacked] = useState(false);
  const asIs = !!r.upload && !packed;
  const ref = useRef<HTMLInputElement>(null);
  const name = base.trim() + ARCHIVE_EXT[format];
  const err = base.trim() ? validateName(name) : validateName('');
  useEffect(() => {
    if (!asIs) ref.current?.select();
  }, [asIs]);
  const submit = () => {
    if (asIs) return r.resolve({ name, format, level, asIs: true });
    setTouched(true);
    if (err) return;
    try {
      localStorage.setItem(LEVEL_KEY, level);
    } catch {
      /* storage blocked: the default is used next time */
    }
    r.resolve({ name, format, level });
  };
  return (
    <Modal
      title={r.title}
      onClose={() => r.resolve(null)}
      onSubmit={submit}
      submitDisabled={!asIs && !!err && touched}
      size="sm"
      footer={
        <>
          <Button onClick={() => r.resolve(null)}>{t('common.actions.cancel')}</Button>
          <Button type="submit" variant="primary" disabled={!asIs && !!err && touched}>{r.upload ? t('actions.upload.zip.confirm') : t('actions.compress.confirm')}</Button>
        </>
      }
    >
      {r.upload && (
        <div role="radiogroup" aria-label={t('actions.upload.zip.how')} className="mb-3 grid gap-1.5">
          {[false, true].map((v) => (
            <button
              key={String(v)}
              type="button"
              role="radio"
              aria-checked={packed === v}
              onClick={() => setPacked(v)}
              className={cn('rounded-lg border px-3 py-2 text-left', packed === v ? 'border-accent bg-accent-soft' : 'border-line hover:bg-hover')}
            >
              <span className={cn('block text-[13px] font-medium', packed === v && 'text-accent')}>{t(v ? 'actions.upload.zip.packed' : 'actions.upload.zip.asIs')}</span>
              <span className="block text-[12px] text-muted">{t(v ? 'actions.upload.zip.packedHint' : 'actions.upload.zip.asIsHint')}</span>
            </button>
          ))}
        </div>
      )}
      {!asIs && (
        <>
      <label htmlFor="compress-name" className="mb-1.5 block text-[12.5px] font-medium text-muted">{t('actions.compress.label')}</label>
      <div className="flex items-center gap-2">
        <Input id="compress-name" ref={ref} value={base} onChange={(e) => (setBase(e.target.value), setTouched(true))} aria-invalid={!!err && touched} className="min-w-0 flex-1" />
        <span className="shrink-0 font-mono text-[12.5px] text-muted">{ARCHIVE_EXT[format]}</span>
      </div>
      {err && touched && <p className="mt-1.5 text-[12px] text-danger">{err}</p>}
      <label htmlFor="compress-format" className="mt-3 mb-1.5 block text-[12.5px] font-medium text-muted">{t('actions.compress.format')}</label>
      <Select id="compress-format" value={format} onChange={(e) => setFormat(e.target.value as ArchiveFormat)} className="w-full">
        {(Object.keys(ARCHIVE_EXT) as ArchiveFormat[]).map((f) => (
          <option key={f} value={f}>{t(`actions.compress.formats.${f}`)}</option>
        ))}
      </Select>
      <p id="compress-level-label" className="mt-3 mb-1.5 text-[12.5px] font-medium text-muted">{t('actions.compress.level')}</p>
      <div role="radiogroup" aria-labelledby="compress-level-label" className={cn('grid grid-cols-4 gap-1 rounded-lg border border-line p-1', format === 'tar' && 'opacity-50')}>
        {COMPRESS_LEVELS.map((l) => (
          <button
            key={l}
            type="button"
            role="radio"
            aria-checked={level === l}
            disabled={format === 'tar'}
            onClick={() => setLevel(l)}
            className={cn('rounded-md px-1 py-1.5 text-[12.5px] disabled:cursor-not-allowed', level === l && format !== 'tar' ? 'bg-accent-soft font-medium text-accent' : 'text-muted enabled:hover:bg-hover enabled:hover:text-fg')}
          >
            {t(`actions.compress.levels.${l}`)}
          </button>
        ))}
      </div>
      <p className="mt-1.5 text-[12px] text-muted">{format === 'tar' ? t('actions.compress.levelTar') : t(`actions.compress.levelHints.${level}`)}</p>
        </>
      )}
    </Modal>
  );
}

/**
 * Name clash in the destination: each item gets an editable suggested name ("Report (2).pdf"),
 * or the existing items are replaced. Replacing is not offered for an item copied into its own
 * folder, or for extracting.
 */
function ConflictDialog({ r }: { r: R<'conflict'> }) {
  const { t } = useT();
  const n = r.conflicts.length;
  const [names, setNames] = useState<Record<string, string>>(() => Object.fromEntries(r.conflicts.map((c) => [c.itemId, r.suggestions[c.itemId] ?? c.name])));
  const errors = Object.fromEntries(
    r.conflicts.map((c) => {
      const v = names[c.itemId]?.trim() ?? '';
      const dup = r.conflicts.some((o) => o.itemId !== c.itemId && names[o.itemId]?.trim().toLowerCase() === v.toLowerCase());
      return [c.itemId, validateName(v) ?? (v.toLowerCase() === c.name.toLowerCase() ? t('dialogs.conflict.sameName') : dup ? t('dialogs.conflict.duplicateName') : null)];
    }),
  );
  const invalid = Object.values(errors).some(Boolean);
  const canReplace = r.mode !== 'extract' && !r.conflicts.some((c) => c.self);
  const submit = () => !invalid && r.resolve({ resolution: 'rename', names: Object.fromEntries(r.conflicts.map((c) => [c.itemId, names[c.itemId].trim()])) });
  const description = r.mode === 'extract' ? 'dialogs.conflict.descriptionExtract' : r.mode === 'copy' ? 'dialogs.conflict.descriptionCopy' : 'dialogs.conflict.descriptionMove';
  return (
    <Modal
      title={n === 1 ? t('dialogs.conflict.titleOne', { name: r.conflicts[0].name }) : t('dialogs.conflict.titleMany', { count: n })}
      icon={<div className="flex size-8 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--c-warning)_15%,transparent)] text-warning"><TriangleExclamationPoint className="size-4" /></div>}
      description={t(description, { count: n, destination: r.destinationName })}
      onClose={() => r.resolve(null)}
      onSubmit={submit}
      submitDisabled={invalid}
      size="md"
      footer={
        <>
          {canReplace && (
            <Button variant="ghost" icon={<Replace className="size-3.5" />} className="mr-auto text-danger" title={t('dialogs.conflict.replaceHint', { count: n })} onClick={() => r.resolve({ resolution: 'replace' })}>
              {t('dialogs.conflict.replace')}
            </Button>
          )}
          <Button onClick={() => r.resolve(null)}>{t('common.actions.cancel')}</Button>
          <Button type="submit" variant="primary" icon={<CopyPlus className="size-3.5" />} disabled={invalid}>
            {t(r.mode === 'extract' ? 'dialogs.conflict.extractRenamed' : r.mode === 'copy' ? 'dialogs.conflict.pasteRenamed' : 'dialogs.conflict.moveRenamed')}
          </Button>
        </>
      }
    >
      <p className="mb-2 text-[12.5px] text-muted">{t('dialogs.conflict.renameHint', { count: n })}</p>
      <div className="grid max-h-[45vh] gap-2.5 overflow-auto p-0.5">
        {r.conflicts.map((c, i) => {
          const err = errors[c.itemId];
          const id = `conflict-name-${i}`;
          return (
            <div key={c.itemId}>
              {n > 1 && (
                <label htmlFor={id} className="mb-1 block truncate text-[12px] text-faint" title={c.name}>
                  {c.name}
                </label>
              )}
              <Input
                id={id}
                data-autofocus={i === 0 || undefined}
                aria-label={n === 1 ? t('dialogs.conflict.newName') : t('dialogs.conflict.newNameFor', { name: c.name })}
                aria-invalid={!!err}
                value={names[c.itemId] ?? ''}
                onChange={(e) => setNames((s) => ({ ...s, [c.itemId]: e.target.value }))}
                onFocus={(e) => {
                  // Select the name without its extension, like rename does.
                  e.currentTarget.setSelectionRange(0, splitName(e.currentTarget.value)[0].length);
                }}
                className="w-full"
              />
              {err && <p className="mt-1 text-[12px] text-danger">{err}</p>}
            </div>
          );
        })}
      </div>
    </Modal>
  );
}

function FolderPickerDialog({ r }: { r: R<'folderPicker'> }) {
  const { t } = useT();
  // Lazy: only the open folder's children and its ancestors are loaded (a real disk has no cheap full tree).
  const [current, setCurrent] = useState<string | null>(r.initialFolderId);
  const [selected, setSelected] = useState<string | null>(r.initialFolderId);
  // The "Recent destinations" entry at the top level opens a list of every remembered destination.
  const [showRecent, setShowRecent] = useState(false);
  const list = useServiceQuery(() => fileService.getFiles(current), [current], ['files']);
  const pathQ = useServiceQuery(() => fileService.getFolderPath(current), [current], ['files']);
  const children = useMemo(() => (list.data ?? []).filter((f) => f.type === 'folder').sort((a, b) => a.name.localeCompare(b.name)), [list.data]);
  const path: FileItem[] = pathQ.data ?? [];
  // An excluded folder (being moved) cannot be opened, so its descendants are never listed;
  // only the folder itself and the open path need checking.
  const insideExcluded = path.some((p) => r.excludeIds.includes(p.id));
  const excluded = (id: string) => insideExcluded || r.excludeIds.includes(id);
  // Folders chosen in earlier pickers (this browser), newest first.
  const recentQ = useServiceQuery(() => loadFolderHistory('destinations'), []);
  const recent = (recentQ.data ?? []).filter((f) => !r.excludeIds.includes(f.id));
  const sel = selected === null ? null : children.find((f) => f.id === selected) ?? path.find((f) => f.id === selected) ?? recent.find((f) => f.id === selected) ?? null;
  const pick = () => {
    if (selected !== null && sel) rememberFolder('destinations', sel);
    r.resolve(selected);
  };
  const selReadOnly = !!sel?.readOnly;
  const open = (f: FileItem) => (setShowRecent(false), setCurrent(f.id), setSelected(f.id));
  const pickDisabled = (showRecent && selected === null) || selReadOnly || sel?.protected === 'tree' || (selected !== null && excluded(selected));
  const here = path[path.length - 1];
  // New folders go into the open folder; drives and folders at the top level can't be created.
  const canCreateAtTop = false;
  const renamable = !!sel && !sel.readOnly && !sel.protected && !excluded(sel.id) && can('files.rename');
  const newFolder = async () => {
    if (!can('files.create') || here?.readOnly || here?.protected === 'tree') return void toast.error(t('dialogs.folderPicker.cantCreate'));
    const name = await dialogs.prompt({ title: t('dialogs.folderPicker.newFolderTitle', { name: here?.name ?? t('dialogs.folderPicker.home') }), label: t('actions.rename.label'), initial: t('dialogs.folderPicker.newFolderName'), confirmLabel: t('common.actions.create'), validate: validateName });
    if (!name) return;
    try {
      const f = await fileService.createFolder(name, current);
      setSelected(f.id);
    } catch (e) {
      toast.error(t('dialogs.folderPicker.cantCreate'), errorMessage(e));
    }
  };
  const renameSelected = async () => {
    if (!sel) return;
    const name = await dialogs.prompt({ title: t('actions.rename.titleFolder'), label: t('actions.rename.label'), initial: sel.name, confirmLabel: t('common.actions.rename'), validate: validateName });
    if (!name || name === sel.name) return;
    try {
      await fileService.renameFile(sel.id, name);
      // The id may change with the name (ADR-11): select it again by name once the list reloads.
      const fresh = await fileService.getFiles(current);
      setSelected(fresh.find((f) => f.type === 'folder' && f.name === name)?.id ?? current);
    } catch (e) {
      toast.error(t('actions.rename.failed'), errorMessage(e));
    }
  };

  return (
    <Modal
      title={r.title}
      onClose={() => r.resolve(undefined)}
      onSubmit={pick}
      submitDisabled={pickDisabled}
      size="md"
      footer={
        <>
          <p className="w-full min-w-0 text-[12.5px] break-words text-muted">
            {t('dialogs.folderPicker.destination')} <b className="text-fg">{sel?.name ?? t('dialogs.folderPicker.home')}</b>
          </p>
          <div className="ml-auto flex shrink-0 gap-2">
            <Button onClick={() => r.resolve(undefined)}>{t('common.actions.cancel')}</Button>
            <Button type="submit" variant="primary" disabled={pickDisabled}>
              {r.confirmLabel}
            </Button>
          </div>
        </>
      }
    >
      <div className="mb-2 flex flex-wrap items-center gap-0.5 text-[12.5px]">
        <button className="flex items-center gap-1 rounded px-1.5 py-0.5 text-muted hover:bg-hover hover:text-fg" onClick={() => (setShowRecent(false), setCurrent(null), setSelected(null))}>
          <House className="size-3.5" /> {t('dialogs.folderPicker.home')}
        </button>
        {showRecent && (
          <span className="flex items-center">
            <ChevronRight className="size-3 text-faint" />
            <span className="px-1.5 py-0.5 text-fg">{t('dialogs.folderPicker.recent')}</span>
          </span>
        )}
        {!showRecent && path.map((p) => (
          <span key={p.id} className="flex items-center">
            <ChevronRight className="size-3 text-faint" />
            <button className="rounded px-1.5 py-0.5 text-muted hover:bg-hover hover:text-fg" onClick={() => open(p)}>
              {p.name}
            </button>
          </span>
        ))}
      </div>
      <div className="h-72 overflow-auto rounded-lg border border-line bg-surface p-1">
        {showRecent ? (
          recent.map((f) => (
            <button
              key={f.id}
              disabled={f.readOnly}
              onClick={() => setSelected(f.id)}
              onDoubleClick={() => open(f)}
              className={cn('flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] disabled:opacity-40', selected === f.id ? 'bg-accent-soft text-accent' : 'hover:bg-hover')}
            >
              <Folder className="size-4 shrink-0 text-sky-500" />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{f.name}</span>
                {f.location && <span className="block truncate text-[11.5px] text-faint">{f.location}</span>}
              </span>
              <span
                role="button"
                tabIndex={-1}
                aria-label={t('dialogs.folderPicker.openFolder')}
                onClick={(e) => (e.stopPropagation(), open(f))}
                className="rounded p-0.5 text-faint hover:bg-surface-2 hover:text-fg"
              >
                <ChevronRight className="size-4" />
              </span>
            </button>
          ))
        ) : list.initialLoading ? (
          <LoadingState />
        ) : list.error ? (
          <p className="p-6 text-center text-[12.5px] text-danger">{list.error}</p>
        ) : !children.length && !(current === null && recent.length) ? (
          <p className="p-6 text-center text-[12.5px] text-muted">{t('dialogs.folderPicker.noSubfolders', { name: path[path.length - 1]?.name ?? t('dialogs.folderPicker.home') })}</p>
        ) : (
          <>
          {current === null && recent.length > 0 && (
            <button
              onClick={() => (setShowRecent(true), setSelected(null))}
              className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-hover"
            >
              <History className="size-4 text-muted" />
              <span className="flex-1 truncate">{t('dialogs.folderPicker.recent')}</span>
              <span className="text-[11px] text-faint">{recent.length}</span>
              <ChevronRight className="size-4 text-faint" />
            </button>
          )}
          {children.map((f) => {
            const ex = excluded(f.id);
            return (
              <button
                key={f.id}
                disabled={ex}
                onClick={() => setSelected(f.id)}
                onDoubleClick={() => !ex && open(f)}
                className={cn('flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] disabled:opacity-40', selected === f.id ? 'bg-accent-soft text-accent' : 'hover:bg-hover')}
              >
                {f.readOnly ? <FolderLock className="size-4 text-sky-500" /> : <Folder className="size-4 text-sky-500" />}
                <span className="flex-1 truncate">{f.name}</span>
                {f.readOnly && <Badge tone="warning">{t('dialogs.folderPicker.readOnly')}</Badge>}
                {ex && <span className="text-[11px] text-faint">{t('dialogs.folderPicker.beingMoved')}</span>}
                {f.itemCount !== 0 && (
                  <span
                    role="button"
                    tabIndex={-1}
                    aria-label={t('dialogs.folderPicker.openFolder')}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!ex) open(f);
                    }}
                    className="rounded p-0.5 text-faint hover:bg-surface-2 hover:text-fg"
                  >
                    <ChevronRight className="size-4" />
                  </span>
                )}
              </button>
            );
          })}
          </>
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Button size="sm" variant="outline" icon={<FolderPlus className="size-3.5" />} disabled={showRecent || (!current && !canCreateAtTop)} onClick={() => void newFolder()}>
          {t('dialogs.folderPicker.newFolder')}
        </Button>
        <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} disabled={!sel || !renamable} onClick={() => void renameSelected()}>
          {t('dialogs.folderPicker.rename')}
        </Button>
        <p className="ml-auto text-[11.5px] text-faint">{t('dialogs.folderPicker.hint')}</p>
      </div>
    </Modal>
  );
}

function ShareDialog({ r }: { r: R<'share'> }) {
  const { t } = useT();
  const [perm, setPerm] = useState<SharePermission>('view');
  const [exp, setExp] = useState('7');
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    try {
      const s = await shareService.createShare(r.item.id, perm, exp === 'never' ? null : Number(exp));
      setLink(shareService.getShareLink(s));
      toast.success(t('dialogs.share.created'), t('dialogs.share.createdBody', { name: r.item.name, permission: t(`dialogs.share.permissions.${perm}`) }));
    } catch (e) {
      if (e instanceof ServiceError && e.code === 'NOT_IMPLEMENTED') {
        toast.info(t('dialogs.share.notAvailable'), t('dialogs.share.notAvailableBody'));
        r.resolve(false);
        return;
      }
      toast.error(t('dialogs.share.failed'), errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={t('dialogs.share.title', { name: r.item.name })}
      description={USE_MOCK_API ? t('dialogs.share.description') : t('dialogs.share.descriptionApi')}
      onClose={() => r.resolve(false)}
      onSubmit={() => (link ? r.resolve(true) : void create())}
      submitDisabled={busy}
      size="sm"
      footer={
        link ? (
          <Button type="submit" variant="primary">{t('dialogs.share.done')}</Button>
        ) : (
          <>
            <Button onClick={() => r.resolve(false)}>{t('common.actions.cancel')}</Button>
            <Button type="submit" variant="primary" loading={busy} icon={<Link2 className="size-3.5" />}>{t('dialogs.share.createLink')}</Button>
          </>
        )
      }
    >
      {link ? (
        <div className="flex items-center gap-2">
          <Input readOnly value={link} className="flex-1" onFocus={(e) => e.currentTarget.select()} />
          <Button icon={<Copy className="size-3.5" />} onClick={async () => ((await copyText(link)) ? toast.success(t('dialogs.share.linkCopied')) : toast.error(t('dialogs.share.copyFailed')))}>{t('common.actions.copy')}</Button>
        </div>
      ) : (
        <div className="grid gap-3">
          <label className="grid gap-1.5 text-[12.5px] font-medium text-muted">
            {t('dialogs.share.permission')}
            <Select value={perm} onChange={(e) => setPerm(e.target.value as SharePermission)}>
              <option value="view">{t('dialogs.share.permissions.view')}</option>
              <option value="download">{t('dialogs.share.permissions.download')}</option>
              <option value="edit">{t('dialogs.share.permissions.edit')}</option>
            </Select>
          </label>
          <label className="grid gap-1.5 text-[12.5px] font-medium text-muted">
            {t('dialogs.share.expires')}
            <Select value={exp} onChange={(e) => setExp(e.target.value)}>
              <option value="1">{t('dialogs.share.inDays', { count: 1 })}</option>
              <option value="7">{t('dialogs.share.inDays', { count: 7 })}</option>
              <option value="30">{t('dialogs.share.inDays', { count: 30 })}</option>
              <option value="never">{t('dialogs.share.never')}</option>
            </Select>
          </label>
        </div>
      )}
    </Modal>
  );
}

/**
 * Folder size and contents, computed by the host only when asked: walking a big folder can take
 * a while, so nothing is loaded until the user presses Calculate.
 */
function FolderTotals({ item }: { item: FileItem }) {
  const { t } = useT();
  const [state, setState] = useState<{ status: 'idle' | 'loading' } | { status: 'done'; s: FolderSummary } | { status: 'error'; message: string }>({ status: 'idle' });
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  const run = async () => {
    setState({ status: 'loading' });
    try {
      const s = await fileService.getFolderSummary(item.id);
      if (alive.current) setState({ status: 'done', s });
    } catch (e) {
      if (alive.current) setState({ status: 'error', message: errorMessage(e) });
    }
  };
  const known = item.itemCount === undefined ? null : <span className="text-muted">{t('dialogs.info.directItems', { count: item.itemCount })}</span>;
  if (state.status === 'done') {
    const { s } = state;
    return (
      <div className="grid gap-0.5">
        <span>{t('dialogs.info.sizeBytes', { size: formatBytes(s.size), bytes: s.size.toLocaleString() })}</span>
        <span className="text-muted">{t('dialogs.info.contains', { files: t('dialogs.info.filesCount', { count: s.files }), folders: t('dialogs.info.foldersCount', { count: s.folders }) })}</span>
        {(s.partial || s.skipped > 0) && <span className="text-[12px] text-warning">{s.partial ? t('dialogs.info.partial') : t('dialogs.info.skipped', { count: s.skipped })}</span>}
        <button type="button" onClick={run} className="w-fit text-[12px] text-accent hover:underline">{t('dialogs.info.recalculate')}</button>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {known}
      <Button size="sm" loading={state.status === 'loading'} onClick={run}>
        {state.status === 'loading' ? t('dialogs.info.calculating') : t('dialogs.info.calculate')}
      </Button>
      {state.status === 'error' && <span className="basis-full text-[12px] text-danger">{state.message}</span>}
    </div>
  );
}

/** Text with a small button that copies it (or `copy`, when that differs from what is shown). */
function Copyable({ text, copy, label }: { text: React.ReactNode; copy: string; label: string }) {
  const { t } = useT();
  return (
    <span className="flex min-w-0 items-start gap-1">
      <span className="min-w-0 break-words">{text}</span>
      <button
        type="button"
        title={label}
        aria-label={label}
        onClick={async () => ((await copyText(copy)) ? toast.success(t('dialogs.info.copied'), copy) : toast.error(t('dialogs.share.copyFailed')))}
        className="-mt-0.5 shrink-0 rounded p-1 text-faint hover:bg-hover hover:text-fg"
      >
        <Copy className="size-3.5" />
      </button>
    </span>
  );
}

/**
 * The folder part of a host path: C:\Users\me\a.txt → C:\Users\me, C:\a.txt → C:\, /home/a → /home,
 * /a → /. Null for a drive or filesystem root itself (it is in no folder).
 */
function parentHostPath(p: string): string | null {
  const trimmed = p.length > 1 && /[\\/]$/.test(p) && !/^[A-Za-z]:[\\/]$/.test(p) ? p.slice(0, -1) : p;
  const i = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  if (i < 0 || i === trimmed.length - 1) return null;
  const head = trimmed.slice(0, i);
  if (head === '') return trimmed[0]; // "/a" → "/"
  if (/^[A-Za-z]:$/.test(head)) return head + trimmed[i]; // "C:\a" → "C:\"
  return head;
}

function InfoDialog({ r }: { r: R<'info'> }) {
  const { t } = useT();
  const q = useServiceQuery(() => fileService.getFileById(r.item.id), [r.item.id], ['files']);
  const it = q.data ?? r.item;
  // The real path on the host, in its own format (Trash items have none).
  const hostPath = useServiceQuery(() => (it.isTrashed ? Promise.resolve(null) : fileService.getHostPaths([it.id]).then((p) => p[0] ?? null)), [it.id, it.isTrashed]).data;
  // Location = the folder the item is in, as a real host path (C:\Users\me\Downloads, /home/me/…),
  // not the display location with the volume's name. Trash items and drives keep the display one.
  const folderPath = hostPath ? parentHostPath(hostPath) : null;
  const location = folderPath ?? it.location;
  const rows: [string, React.ReactNode][] = [
    [t('dialogs.info.name'), <Copyable text={it.name} copy={it.name} label={t('dialogs.info.copyName')} />],
    [t('dialogs.info.type'), typeLabel(it)],
    [t('dialogs.info.size'), it.type === 'folder' ? <FolderTotals key={it.id} item={it} /> : t('dialogs.info.sizeBytes', { size: formatBytes(it.size), bytes: it.size.toLocaleString() })],
    [t('dialogs.info.location'), location ? <Copyable text={folderPath ? <span className="font-mono text-[12px]">{location}</span> : location} copy={location} label={t('dialogs.info.copyLocation')} /> : '—'],
    ...(hostPath ? ([[t('dialogs.info.path'), <Copyable text={<span className="font-mono text-[12px]">{hostPath}</span>} copy={hostPath} label={t('dialogs.info.copyPath')} />]] as [string, React.ReactNode][]) : []),
    [t('dialogs.info.mimeType'), it.mimeType ?? (it.type === 'folder' ? 'inode/directory' : '—')],
    [t('dialogs.info.created'), formatDate(it.createdAt, true)],
    [t('dialogs.info.modified'), formatDate(it.modifiedAt, true)],
    [t('dialogs.info.lastOpened'), formatDate(it.accessedAt, true)],
    [t('dialogs.info.permissions'), it.readOnly ? <Badge tone="warning">{t('dialogs.info.readOnly')}</Badge> : <Badge tone="success">{t('dialogs.info.readWrite')}</Badge>],
    [t('dialogs.info.id'), <code className="font-mono text-[11.5px]">{it.id}</code>],
  ];
  return (
    <Modal title={it.name} icon={<FileIcon item={it} className="size-6" />} onClose={() => r.resolve(true)} size="md" footer={<Button onClick={() => r.resolve(true)}>{t('common.actions.close')}</Button>}>
      <dl className="grid grid-cols-[110px_1fr] gap-x-4 gap-y-2 text-[13px]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="min-w-0 break-words">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-3 flex gap-2">
        {it.isStarred && <Badge tone="warning">{t('dialogs.info.starred')}</Badge>}
        {it.isShared && <Badge tone="accent">{t('dialogs.info.shared')}</Badge>}
      </div>
    </Modal>
  );
}

/**
 * Get info for a selection: how many files and folders, the files' total size, and each item's
 * size. Folder sizes are calculated by the host only when asked (one by one, or all at once).
 */
function InfoManyDialog({ r }: { r: R<'infoMany'> }) {
  const { t } = useT();
  const files = r.items.filter((i) => i.type === 'file');
  const folders = r.items.filter((i) => i.type === 'folder');
  const fileBytes = files.reduce((n, f) => n + (f.size || 0), 0);
  type S = { status: 'loading' } | { status: 'done'; s: FolderSummary } | { status: 'error'; message: string };
  const [sums, setSums] = useState<Record<string, S>>({});
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  const calc = async (id: string) => {
    setSums((m) => ({ ...m, [id]: { status: 'loading' } }));
    try {
      const s = await fileService.getFolderSummary(id);
      if (alive.current) setSums((m) => ({ ...m, [id]: { status: 'done', s } }));
    } catch (e) {
      if (alive.current) setSums((m) => ({ ...m, [id]: { status: 'error', message: errorMessage(e) } }));
    }
  };
  const calcAll = async () => {
    for (const f of folders) if (sums[f.id]?.status !== 'done') await calc(f.id);
  };
  const done = folders.map((f) => sums[f.id]).filter((s): s is Extract<S, { status: 'done' }> => s?.status === 'done');
  const allDone = done.length === folders.length;
  const busy = folders.some((f) => sums[f.id]?.status === 'loading');
  const total = fileBytes + done.reduce((n, d) => n + d.s.size, 0);
  const inside = done.reduce((a, d) => ({ files: a.files + d.s.files, folders: a.folders + d.s.folders }), { files: 0, folders: 0 });
  const sorted = [...folders, ...files];
  return (
    <Modal
      title={t('dialogs.infoMany.title', { count: r.items.length })}
      icon={<Info className="size-5 text-accent" />}
      onClose={() => r.resolve(true)}
      size="md"
      footer={
        <>
          {folders.length > 0 && !allDone && (
            <Button className="mr-auto" loading={busy} onClick={() => void calcAll()}>
              {t('dialogs.infoMany.calculateAll', { count: folders.length })}
            </Button>
          )}
          <Button onClick={() => r.resolve(true)}>{t('common.actions.close')}</Button>
        </>
      }
    >
      <dl className="grid grid-cols-[130px_1fr] gap-x-4 gap-y-2 text-[13px]">
        <dt className="text-muted">{t('dialogs.infoMany.selected')}</dt>
        <dd>{t('dialogs.info.contains', { files: t('dialogs.info.filesCount', { count: files.length }), folders: t('dialogs.info.foldersCount', { count: folders.length }) })}</dd>
        <dt className="text-muted">{t('dialogs.infoMany.filesSize')}</dt>
        <dd>{t('dialogs.info.sizeBytes', { size: formatBytes(fileBytes), bytes: fileBytes.toLocaleString() })}</dd>
        {folders.length > 0 && (
          <>
            <dt className="text-muted">{t('dialogs.infoMany.totalSize')}</dt>
            <dd>
              {allDone ? (
                <span className="grid gap-0.5">
                  <span>{t('dialogs.info.sizeBytes', { size: formatBytes(total), bytes: total.toLocaleString() })}</span>
                  <span className="text-muted">{t('dialogs.infoMany.insideFolders', { files: t('dialogs.info.filesCount', { count: inside.files }), folders: t('dialogs.info.foldersCount', { count: inside.folders }) })}</span>
                </span>
              ) : (
                <span className="text-muted">{t('dialogs.infoMany.needsFolders', { count: folders.length - done.length })}</span>
              )}
            </dd>
          </>
        )}
      </dl>
      <ul className="mt-4 max-h-[40vh] divide-y divide-line/60 overflow-auto rounded-lg border border-line">
        {sorted.map((it) => {
          const s = sums[it.id];
          return (
            <li key={it.id} className="flex items-center gap-2.5 px-3 py-2 text-[13px]">
              <FileIcon item={it} className="size-4" />
              <span className="min-w-0 flex-1 truncate" title={it.name}>{it.name}</span>
              <span className="shrink-0 text-[12.5px] text-muted tabular-nums">
                {it.type === 'file' ? (
                  formatBytes(it.size)
                ) : s?.status === 'done' ? (
                  <span title={t('dialogs.info.contains', { files: t('dialogs.info.filesCount', { count: s.s.files }), folders: t('dialogs.info.foldersCount', { count: s.s.folders }) })}>{formatBytes(s.s.size)}</span>
                ) : s?.status === 'error' ? (
                  <span className="text-danger" title={s.message}>{t('dialogs.infoMany.failed')}</span>
                ) : (
                  <Button size="sm" variant="ghost" loading={s?.status === 'loading'} onClick={() => void calc(it.id)}>
                    {t('dialogs.info.calculate')}
                  </Button>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}

// Labels are i18n keys under dialogs.shortcuts.items; key words like "Click" under dialogs.shortcuts.keys (prefixed with "@").
const SHORTCUTS: [string, string[]][] = [
  ['openPreview', ['Enter']],
  ['quickPreview', ['Space']],
  ['backForward', ['Alt', '← / →']],
  ['parentFolder', ['Alt', '↑']],
  ['selectAll', ['Ctrl', 'A']],
  ['rangeSelect', ['Shift / Ctrl', '@click']],
  ['moveFocus', ['@arrows']],
  ['copyCutPaste', ['Ctrl', 'C / X / V']],
  ['duplicate', ['Ctrl', 'D']],
  ['rename', ['F2']],
  ['getInfo', ['Alt', 'Enter']],
  ['moveToTrash', ['Delete']],
  ['deletePermanently', ['Shift', 'Delete']],
  ['newFolder', ['Ctrl', 'Shift', 'N']],
  ['uploadFiles', ['Ctrl', 'U']],
  ['search', ['Ctrl', 'F']],
  ['toggleDropZone', ['Ctrl', '\\']],
  ['toggleSidebar', ['Ctrl', 'B']],
  ['copyWhileDragging', ['Ctrl / Alt', '@drop']],
  ['clearClose', ['Esc']],
];

function ShortcutsDialog({ r }: { r: R<'shortcuts'> }) {
  const { t } = useT();
  return (
    <Modal title={t('dialogs.shortcuts.title')} icon={<Info className="size-5 text-accent" />} onClose={() => r.resolve(true)} size="lg">
      <div className="grid gap-x-8 gap-y-1.5 sm:grid-cols-2">
        {SHORTCUTS.map(([id, keys]) => (
          <div key={id} className="flex items-center justify-between gap-3 border-b border-line/60 py-1.5 text-[13px]">
            <span className="text-muted">{t(`dialogs.shortcuts.items.${id}`)}</span>
            <span className="flex shrink-0 gap-1">
              {keys.map((k) => (
                <Kbd key={k}>{k.startsWith('@') ? t(`dialogs.shortcuts.keys.${k.slice(1)}`) : k}</Kbd>
              ))}
            </span>
          </div>
        ))}
      </div>
      <p className="mt-3 text-[12px] text-faint">{t('dialogs.shortcuts.touchHint')}</p>
    </Modal>
  );
}

const FileEditor = lazy(() => import('../files/code/FileEditor'));

/** ?preview=<id> in the URL without an open preview (reload, Forward): open it. */
function PreviewFromUrl() {
  const location = useLocation();
  const open = useUi((s) => !!s.preview);
  const id = new URLSearchParams(location.search).get('preview');
  useEffect(() => {
    if (!id || open) return;
    let live = true;
    void (async () => {
      try {
        const item = await fileService.getFileById(id);
        const siblings = item.isTrashed ? [item] : await fileService.getFiles(item.parentId === 'root' ? null : item.parentId).catch(() => [item]);
        if (live && !useUi.getState().preview) useUi.getState().set({ preview: { item, siblings } });
      } catch {
        /* gone or not allowed: stay where we are */
      }
    })();
    return () => {
      live = false;
    };
  }, [id, open]);
  return null;
}

export function DialogHost() {
  const stack = useDialogs((s) => s.stack);
  const editor = useUi((s) => s.editor);
  return (
    <>
      <PreviewFromUrl />
      {editor && (
        <Suspense fallback={null}>
          <FileEditor key={editor.item.id} item={editor.item} />
        </Suspense>
      )}
      {stack.map((r, i) => {
        const key = `${r.type}-${i}`;
        switch (r.type) {
          case 'confirm':
            return <ConfirmDialog key={key} r={r} />;
          case 'duplicates':
            return <DuplicatesDialog key={key} r={r} />;
          case 'alert':
            return <AlertDialog key={key} r={r} />;
          case 'prompt':
            return <PromptDialog key={key} r={r} />;
          case 'compress':
            return <CompressDialog key={key} r={r} />;
          case 'conflict':
            return <ConflictDialog key={key} r={r} />;
          case 'folderPicker':
            return <FolderPickerDialog key={key} r={r} />;
          case 'share':
            return <ShareDialog key={key} r={r} />;
          case 'info':
            return <InfoDialog key={key} r={r} />;
          case 'infoMany':
            return <InfoManyDialog key={key} r={r} />;
          case 'largeScan':
            return <LargeScanDialog key={key} r={r} />;
          case 'bulkRename':
            return <BulkRenameDialog key={key} r={r} />;
          case 'uploadClash':
            return <UploadClashDialog key={key} r={r} />;
          case 'shortcuts':
            return <ShortcutsDialog key={key} r={r} />;
        }
      })}
    </>
  );
}
