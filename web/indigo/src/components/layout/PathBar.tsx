import { useEffect, useRef, useState } from 'react';
import { CornerDownLeft, TextCursorInput, X } from 'lucide-react';
import type { FileItem } from '../../types';
import { Breadcrumbs } from './Breadcrumbs';
import { IconButton } from '../common/ui';
import { fileService } from '../../services';
import { fileActions } from '../../hooks/fileActions';
import { resolvePath } from '../../utils/resolvePath';
import { cn } from '../../utils/format';
import { useT } from '../../i18n';
import { useServerInfo } from '../../hooks/useAppData';

interface Props {
  path: FileItem[];
  folderId: string | null;
  onNavigate: (folderId: string | null) => void;
  /** Called when the path input opens or closes (the files page hides other controls on phones). */
  onEditingChange?: (editing: boolean) => void;
}

/**
 * Breadcrumbs with an "enter a path" mode (button or Ctrl+L): a typed folder path opens that
 * folder; a file path opens the file's folder and previews the file.
 */
export function PathBar({ path, folderId, onNavigate, onEditingChange }: Props) {
  const { t } = useT();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const os = useServerInfo().data?.platform;
  const example = os === 'windows' ? 'C:\\Users\\Public\\Documents' : os === 'android' ? '/storage/emulated/0/Download' : '/home/user/Documents';

  /** Opens the input with the current folder's real path on the host (empty at the top level). */
  const start = () => {
    setText('');
    setError(null);
    setEditing(true);
    if (!folderId) return;
    const asked = folderId;
    fileService
      .getHostPaths([asked])
      .then(([p]) => {
        if (latest.current !== asked) return;
        setText((cur) => (cur === '' ? p : cur));
        requestAnimationFrame(() => input.current?.select());
      })
      .catch(() => {});
  };
  const latest = useRef(folderId);
  latest.current = folderId;
  const stop = () => {
    setEditing(false);
    setError(null);
  };

  useEffect(() => {
    if (editing) input.current?.select();
    onEditingChange?.(editing);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'l') {
        if (document.querySelector('[aria-modal="true"]')) return; // a preview or dialog is open
        e.preventDefault();
        start();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const go = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const hit = await resolvePath(text, folderId).catch(() => null);
      if (!hit) {
        setError(t('layout.breadcrumbs.pathNotFound'));
        return;
      }
      onNavigate(hit.folder?.id ?? null);
      stop();
      if (hit.file) {
        const siblings = await fileService.getFiles(hit.folder?.id ?? null).catch(() => [hit.file!]);
        fileActions.preview(hit.file, siblings);
      }
    } finally {
      setBusy(false);
    }
  };

  if (!editing) {
    return (
      <>
        <Breadcrumbs path={path} onNavigate={onNavigate} />
        <IconButton size="sm" label={t('layout.breadcrumbs.enterPath')} title={t('layout.breadcrumbs.enterPathShortcut')} onClick={start}>
          <TextCursorInput className="size-4" />
        </IconButton>
      </>
    );
  }
  return (
    <form
      className="relative flex min-w-0 flex-1 items-center gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        void go();
      }}
    >
      <input
        ref={input}
        value={text}
        onChange={(e) => (setText(e.target.value), setError(null))}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            stop();
          }
        }}
        onBlur={(e) => {
          if (!e.currentTarget.form?.contains(e.relatedTarget as Node)) stop();
        }}
        aria-label={t('layout.breadcrumbs.pathLabel')}
        aria-invalid={!!error}
        aria-describedby={error ? 'path-bar-error' : undefined}
        placeholder={t('layout.breadcrumbs.pathPlaceholder', { example })}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        enterKeyHint="go"
        className={cn('h-7 min-w-0 flex-1 rounded-md border bg-surface px-2 font-mono text-[12.5px] text-fg outline-none focus:ring-2 focus:ring-accent-soft', error ? 'border-danger' : 'border-line focus:border-accent')}
      />
      <IconButton size="sm" type="submit" label={t('layout.breadcrumbs.goToPath')} disabled={busy}>
        <CornerDownLeft className="size-4" />
      </IconButton>
      <IconButton size="sm" type="button" label={t('common.actions.cancel')} onClick={stop}>
        <X className="size-4" />
      </IconButton>
      {error && (
        <p id="path-bar-error" role="alert" className="absolute top-full left-0 z-20 mt-1 rounded-md border border-danger/40 bg-surface px-2 py-1 text-[12px] text-danger shadow">
          {error}
        </p>
      )}
    </form>
  );
}
