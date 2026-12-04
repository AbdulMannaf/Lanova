/**
 * Full-screen editor for text, code and Markdown files (lazy chunk), saving straight to the host
 * (PUT /files/{id}/content). Opened from the context menu, the preview's Edit button or
 * fileActions.edit().
 *
 * - Ctrl/⌘+S saves; the title shows unsaved changes; closing with changes asks first, and the
 *   browser warns before leaving the page.
 * - Saves send the modifiedAt the editor loaded: if the file changed on the host meanwhile the
 *   user chooses to overwrite it or reload it (their edits are kept until they decide).
 * - Markdown has a live side-by-side preview.
 */
import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Columns2, Save, WrapText, X } from 'lucide-react';
import { fileService } from '../../../services';
import { useUi } from '../../../stores/uiStore';
import { dialogs } from '../../../stores/dialogStore';
import { toast } from '../../../stores/toastStore';
import { ServiceError, errorMessage } from '../../../services/errors';
import { Button, ErrorState, IconButton, LoadingState } from '../../common/ui';
import { FileIcon } from '../FileIcon';
import { renderMarkdown } from './markdown';
import { isMarkdown } from './TextPreview';
import { formatBytes } from '../../../utils/files';
import { cn } from '../../../utils/format';
import { t as tr, useT } from '../../../i18n';
import type { FileItem } from '../../../types';

const CodeMirror = lazy(() => import('./CodeMirror'));

export default function FileEditor({ item: initial }: { item: FileItem }) {
  const { t } = useT();
  const set = useUi((s) => s.set);
  const [item, setItem] = useState(initial);
  const [loaded, setLoaded] = useState<{ text: string; modifiedAt: string } | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [wrap, setWrap] = useState(item.extension === 'txt' || isMarkdown(item.extension ?? ''));
  const md = isMarkdown(item.extension ?? '');
  const [split, setSplit] = useState(md && window.innerWidth >= 900);
  const dirty = loaded !== null && text !== loaded.text;

  const load = useCallback(async () => {
    setError(null);
    setLoaded(null);
    try {
      const [fresh, preview, type] = await Promise.all([fileService.getFileById(initial.id), fileService.getPreview(initial.id), fileService.getFileType(initial.id)]);
      if (!type.editable) throw new ServiceError('FORBIDDEN', tr('files.editor.notEditable'));
      setItem(fresh);
      setLoaded({ text: preview.text ?? '', modifiedAt: fresh.modifiedAt });
      setText(preview.text ?? '');
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [initial.id]);
  useEffect(() => void load(), [load]);

  // Leaving the page with unsaved edits asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const close = useCallback(async () => {
    if (dirty && !(await dialogs.confirm({ title: tr('files.editor.discardTitle'), message: tr('files.editor.discardMessage', { name: item.name }), confirmLabel: tr('files.editor.discard'), danger: true }))) return;
    set({ editor: null });
  }, [dirty, item.name, set]);

  const save = useCallback(
    async (force = false) => {
      if (!loaded || saving) return;
      setSaving(true);
      try {
        const saved = await fileService.saveFileContent(item.id, text, force ? null : loaded.modifiedAt);
        setItem(saved);
        setLoaded({ text, modifiedAt: saved.modifiedAt });
        toast.success(tr('files.editor.saved'), saved.name);
      } catch (e) {
        if (e instanceof ServiceError && e.apiCode === 'modified') {
          if (await dialogs.confirm({ title: tr('files.editor.conflictTitle'), message: tr('files.editor.conflictMessage', { name: item.name }), confirmLabel: tr('files.editor.overwrite'), danger: true })) {
            setSaving(false);
            return void save(true);
          }
          if (await dialogs.confirm({ title: tr('files.editor.reloadTitle'), message: tr('files.editor.reloadMessage'), confirmLabel: tr('files.editor.reload'), danger: true })) void load();
        } else toast.error(tr('files.editor.saveFailed'), errorMessage(e));
      } finally {
        setSaving(false);
      }
    },
    [item.id, item.name, load, loaded, saving, text],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void save();
      }
      if (e.key === 'Escape' && !(e.target as HTMLElement).closest('.cm-panel, [role=dialog][aria-modal=true]:not([data-editor])')) void close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close, save]);

  const html = useMemo(() => (md && split ? renderMarkdown(text) : ''), [md, split, text]);

  return createPortal(
    <div data-editor className="lanova-overlay fixed inset-0 z-[65] flex flex-col bg-bg text-fg animate-fade" role="dialog" aria-modal="true" aria-label={t('files.editor.aria', { name: item.name })}>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-surface px-3">
        <FileIcon item={item} className="size-4" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium">
            {dirty && <span className="mr-1 text-accent" aria-label={t('files.editor.unsaved')}>●</span>}
            {item.name}
          </p>
          <p className="truncate text-[11.5px] text-muted">
            {loaded ? `${formatBytes(new Blob([text]).size)} · ${t('files.editor.lines', { count: text.split('\n').length })}` : ' '}
            {dirty && ` · ${t('files.editor.unsaved')}`}
          </p>
        </div>
        {md && (
          <IconButton label={t('files.editor.togglePreview')} active={split} onClick={() => setSplit(!split)} className="max-sm:hidden">
            <Columns2 className="size-4" />
          </IconButton>
        )}
        <IconButton label={t('files.editor.wrap')} active={wrap} onClick={() => setWrap(!wrap)}>
          <WrapText className="size-4" />
        </IconButton>
        <Button variant="primary" icon={<Save className="size-3.5" />} loading={saving} disabled={!dirty || !loaded} onClick={() => void save()} title={t('files.editor.saveShortcut')}>
          {t('files.editor.save')}
        </Button>
        <IconButton label={t('files.editor.close')} onClick={() => void close()}>
          <X className="size-4" />
        </IconButton>
      </header>
      <div className="min-h-0 flex-1">
        {error ? (
          <ErrorState message={error} onRetry={() => void load()} />
        ) : !loaded ? (
          <LoadingState />
        ) : (
          <div className={cn('grid h-full min-h-0', split ? 'grid-cols-2' : 'grid-cols-1')}>
            <Suspense fallback={<LoadingState />}>
              <CodeMirror value={loaded.text} ext={item.extension ?? ''} wrap={wrap} onChange={setText} onSave={() => void save()} label={t('files.editor.aria', { name: item.name })} autoFocus />
            </Suspense>
            {split && (
              <div className="min-h-0 overflow-auto border-l border-line bg-bg p-6">
                <article className="prose-md mx-auto max-w-3xl text-[14px]" dangerouslySetInnerHTML={{ __html: html }} />
              </div>
            )}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
