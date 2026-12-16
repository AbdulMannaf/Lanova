/**
 * Uploads that stopped because the page was closed or reloaded: the host still holds what it
 * received, so the user can pick the same files again and the upload continues where it stopped.
 * Shown once after sign-in, until the uploads are continued or discarded.
 */
import { useEffect, useRef, useState } from 'react';
import { CloudUpload, X } from 'lucide-react';
import { fileService } from '../../services';
import { fileActions } from '../../hooks/fileActions';
import { toast } from '../../stores/toastStore';
import { useT } from '../../i18n';
import { formatBytes } from '../../utils/files';
import { matchesPending, type PendingUpload } from '../../utils/pendingUploads';
import { Button } from '../common/ui';

type Pending = { upload: PendingUpload; received: number };

export function ResumeUploads() {
  const { t } = useT();
  const [list, setList] = useState<Pending[]>([]);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    fileService.getPendingUploads().then(
      (found) => live && setList(found),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);

  if (!list.length) return null;

  const picked = (files: File[]) => {
    const pairs: { upload: PendingUpload; file: File }[] = [];
    const left: Pending[] = [];
    for (const p of list) {
      // Same name and size; a file with the same date too is preferred.
      const same = files.filter((f) => matchesPending(p.upload, f) && !pairs.some((x) => x.file === f));
      const file = same.find((f) => f.lastModified === p.upload.lastModified) ?? same[0];
      if (file) pairs.push({ upload: p.upload, file });
      else left.push(p);
    }
    if (!pairs.length) return toast.error(t('actions.upload.resume.noMatch'), t('actions.upload.resume.noMatchBody'));
    setList(left);
    void fileActions.resumeUploads(pairs);
  };
  const discard = () => {
    fileService.discardPendingUploads(list.map((p) => p.upload.id));
    setList([]);
  };
  const shown = list.slice(0, 3);

  return (
    <div role="region" aria-label={t('actions.upload.resume.title', { count: list.length })} className="fixed bottom-4 left-4 z-40 w-[min(22rem,calc(100vw-2rem))] rounded-xl border border-line bg-elevated p-3 shadow-xl backdrop-blur-xl">
      <div className="flex items-start gap-2.5">
        <CloudUpload className="mt-0.5 size-5 shrink-0 text-accent" />
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium">{t('actions.upload.resume.title', { count: list.length })}</p>
          <p className="mt-0.5 text-[12px] text-muted">{t('actions.upload.resume.body')}</p>
          <ul className="mt-2 space-y-0.5 text-[12px]">
            {shown.map((p) => (
              <li key={p.upload.id} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate" title={p.upload.name}>{p.upload.name}</span>
                <span className="shrink-0 text-faint tabular-nums">{t('actions.upload.resume.progress', { received: formatBytes(p.received), size: formatBytes(p.upload.size) })}</span>
              </li>
            ))}
            {list.length > shown.length && <li className="text-faint">{t('actions.upload.resume.more', { count: list.length - shown.length })}</li>}
          </ul>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="primary" onClick={() => input.current?.click()}>
              {t('actions.upload.resume.choose')}
            </Button>
            <Button size="sm" variant="ghost" onClick={discard}>
              {t('actions.upload.resume.discard')}
            </Button>
          </div>
        </div>
        <button type="button" onClick={() => setList([])} aria-label={t('actions.upload.resume.later')} title={t('actions.upload.resume.later')} className="rounded p-0.5 text-faint hover:bg-hover hover:text-fg">
          <X className="size-4" />
        </button>
      </div>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          picked([...(e.target.files ?? [])]);
          e.target.value = '';
        }}
      />
    </div>
  );
}
