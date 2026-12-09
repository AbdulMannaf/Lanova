import { memo, useEffect, useState } from 'react';
import { File, FileArchive, FileCode, FileImage, FileMusic, FileSpreadsheet, FileText, FileType, FileVideoCamera, Folder, FolderLock, Play, Presentation } from 'lucide-react';
import type { FileItem, FileKind } from '../../types';
import { getFileKind } from '../../utils/files';
import { cn } from '../../utils/format';
import { fileService } from '../../services';
import { heicThumbnail, isHeicName } from '../../utils/heic';

const map: Record<FileKind, { Icon: typeof File; color: string; bg: string }> = {
  folder: { Icon: Folder, color: 'text-sky-500 dark:text-sky-400', bg: 'bg-sky-500/10' },
  pdf: { Icon: FileType, color: 'text-red-500 dark:text-red-400', bg: 'bg-red-500/10' },
  image: { Icon: FileImage, color: 'text-emerald-500 dark:text-emerald-400', bg: 'bg-emerald-500/10' },
  video: { Icon: FileVideoCamera, color: 'text-fuchsia-500 dark:text-fuchsia-400', bg: 'bg-fuchsia-500/10' },
  audio: { Icon: FileMusic, color: 'text-orange-500 dark:text-orange-400', bg: 'bg-orange-500/10' },
  text: { Icon: FileText, color: 'text-slate-500 dark:text-slate-300', bg: 'bg-slate-500/10' },
  document: { Icon: FileText, color: 'text-blue-600 dark:text-blue-400', bg: 'bg-blue-500/10' },
  spreadsheet: { Icon: FileSpreadsheet, color: 'text-green-600 dark:text-green-400', bg: 'bg-green-500/10' },
  presentation: { Icon: Presentation, color: 'text-amber-600 dark:text-amber-400', bg: 'bg-amber-500/10' },
  archive: { Icon: FileArchive, color: 'text-yellow-600 dark:text-yellow-400', bg: 'bg-yellow-500/10' },
  code: { Icon: FileCode, color: 'text-violet-500 dark:text-violet-400', bg: 'bg-violet-500/10' },
  unknown: { Icon: File, color: 'text-zinc-500 dark:text-zinc-400', bg: 'bg-zinc-500/10' },
};

export const kindColor = (k: FileKind) => map[k].color;
export const kindBg = (k: FileKind) => map[k].bg;

export const FileIcon = memo(function FileIcon({ item, kind, className }: { item?: FileItem; kind?: FileKind; className?: string }) {
  const k = kind ?? (item ? getFileKind(item) : 'unknown');
  const { Icon, color } = item?.type === 'folder' && item.readOnly ? { ...map.folder, Icon: FolderLock } : map[k];
  return <Icon className={cn('shrink-0', color, className ?? 'size-4')} strokeWidth={1.75} />;
});

/** Thumbnail URLs the host had none for: asked once per page load, then the icon is shown right away. */
const missing = new Set<string>();

/** Lazy scaled thumbnail (images, and videos, audio covers, PDFs… where the host has one), icon tile otherwise. */
export const Thumbnail = memo(function Thumbnail({ item, className, iconClass, size }: { item: FileItem; className?: string; iconClass?: string; size?: number }) {
  const kind = getFileKind(item);
  const url = fileService.getThumbnailUrl(item, size);
  const [failed, setFailed] = useState(false);
  // HEIC the host could not make a thumbnail of: decoded in the browser (once visible, two at a time).
  const heic = isHeicName(item.name) && (failed || (!!url && missing.has(url)));
  const [decoded, setDecoded] = useState<string | null>(null);
  useEffect(() => {
    const src = heic ? fileService.getContentUrl(item) : undefined;
    if (!src) return;
    let alive = true;
    heicThumbnail(src, size ?? 320, item.size ?? 0).then((u) => alive && setDecoded(u), () => {});
    return () => {
      alive = false;
    };
  }, [heic, item, size]);
  if (decoded) return <img src={decoded} alt="" draggable={false} className={cn('object-cover', className)} />;
  if (url && !failed && !missing.has(url)) {
    const img = (
      <img
        src={url}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        onError={() => {
          missing.add(url);
          setFailed(true);
        }}
        className={cn('object-cover', className)}
      />
    );
    if (kind !== 'video') return img;
    return (
      <div className={cn('relative', className)}>
        {img}
        <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <span className="flex size-8 items-center justify-center rounded-full bg-black/55 text-white">
            <Play className="size-4 translate-x-px fill-current" />
          </span>
        </span>
      </div>
    );
  }
  return (
    <div className={cn('flex items-center justify-center', map[kind].bg, className)}>
      <FileIcon item={item} className={iconClass ?? 'size-8'} />
    </div>
  );
});
