import type { FileItem, FileKind, SortDirection, SortField } from '../types';
import { i18n, t } from '../i18n';

const EXT_KIND: Record<string, FileKind> = {};
const reg = (kind: FileKind, exts: string) => exts.split(' ').forEach((e) => (EXT_KIND[e] = kind));
reg('pdf', 'pdf');
reg('image', 'jpg jpeg png gif webp svg heic bmp avif tiff');
reg('video', 'mp4 mov mkv webm avi m4v');
reg('audio', 'mp3 flac wav m4a ogg aac m3u');
reg('text', 'txt md log rtf example');
reg('document', 'doc docx odt pages');
reg('spreadsheet', 'xls xlsx ods csv numbers');
reg('presentation', 'ppt pptx odp key');
reg('archive', 'zip rar 7z gz tar bz2 xz iso img');
reg('code', 'ts tsx js jsx json css scss html py go kt java c cpp h rs sh yml yaml sql xml php rb swift toml');

export function getExtension(name: string): string | undefined {
  const i = name.lastIndexOf('.');
  if (i <= 0 || i === name.length - 1) return undefined;
  return name.slice(i + 1).toLowerCase();
}

export function getFileKind(item: Pick<FileItem, 'type' | 'extension' | 'mimeType' | 'name'>): FileKind {
  if (item.type === 'folder') return 'folder';
  const ext = item.extension ?? getExtension(item.name);
  if (ext && EXT_KIND[ext]) return EXT_KIND[ext];
  const m = item.mimeType ?? '';
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  if (m.startsWith('text/')) return 'text';
  if (m === 'application/pdf') return 'pdf';
  return 'unknown';
}

/** Translated, singular kind name ("Image", "छवि"). */
export const kindLabel = (kind: FileKind): string => t(`common.kinds.${kind}`);

export function typeLabel(item: FileItem): string {
  const kind = getFileKind(item);
  if (kind === 'folder') return kindLabel('folder');
  const ext = item.extension ?? getExtension(item.name);
  if (!ext) return kindLabel(kind);
  return kind === 'unknown' ? t('common.typeLabel.file', { ext: ext.toUpperCase() }) : t('common.typeLabel.withExt', { ext: ext.toUpperCase(), kind: kindLabel(kind) });
}

export const PREVIEWABLE: FileKind[] = ['image', 'pdf', 'text', 'code', 'audio', 'video', 'spreadsheet', 'document'];
/** Largest file the editor opens (same limit as the hosts, docs/API.md). */
export const MAX_EDIT_BYTES = 5 * 1024 * 1024;
const EDITABLE_EXT = new Set(['csv', 'tsv', 'svg', 'json', 'xml', 'yml', 'yaml', 'ini', 'conf', 'cfg', 'env', 'toml', 'properties', 'gitignore', 'editorconfig']);
/** Candidate for the editor (the host decides with GET /files/{id}/type when it opens). */
export const isEditable = (item: FileItem) =>
  item.type === 'file' && !item.readOnly && item.size <= MAX_EDIT_BYTES &&
  (['text', 'code'].includes(getFileKind(item)) || EDITABLE_EXT.has((item.extension ?? '').toLowerCase()));
/** Archives the hosts can extract (docs/API.md "Archives"). */
export const isArchive = (item: Pick<FileItem, 'name'>) => /\.(zip|tar|tgz|tar\.gz|gz)$/i.test(item.name);

/** Shortcut files that open what they point to (docs/API.md "Shortcuts and links"). */
export const isShortcut = (item: Pick<FileItem, 'type' | 'name'>) => item.type === 'file' && /\.(lnk|url|desktop)$/i.test(item.name);

export const isPreviewable = (item: FileItem) => item.type === 'file' && PREVIEWABLE.includes(getFileKind(item));

export function formatBytes(bytes: number, decimals = 1): string {
  const unit = (i: number) => t(`common.units.bytes.${i}`);
  if (!bytes) return `${i18n.number(0)} ${unit(0)}`;
  const k = 1000;
  const i = Math.min(5, Math.floor(Math.log(bytes) / Math.log(k)));
  const v = bytes / Math.pow(k, i);
  const digits = i === 0 || v >= 100 ? 0 : decimals;
  return `${i18n.number(v, { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${unit(i)}`;
}

export function splitName(name: string): [string, string] {
  const ext = getExtension(name);
  return ext ? [name.slice(0, -(ext.length + 1)), `.${name.slice(-ext.length)}`] : [name, ''];
}

/** "Report.pdf" -> "Report (2).pdf" until unused */
export function uniqueName(name: string, taken: Set<string>): string {
  const lower = new Set([...taken].map((t) => t.toLowerCase()));
  if (!lower.has(name.toLowerCase())) return name;
  const [base0, ext] = splitName(name);
  const base = base0.replace(/ \(\d+\)$/, '');
  for (let n = 2; ; n++) {
    const c = `${base} (${n})${ext}`;
    if (!lower.has(c.toLowerCase())) return c;
  }
}

const INVALID = /[\\/:*?"<>|]/;
export function validateName(name: string): string | null {
  const n = name.trim();
  if (!n) return t('common.validation.nameEmpty');
  if (n.length > 255) return t('common.validation.nameTooLong', { max: 255 });
  if (INVALID.test(n)) return t('common.validation.nameInvalidChars', { chars: '\\ / : * ? " < > |' });
  if (n === '.' || n === '..') return t('common.validation.nameReserved');
  return null;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function sortItems(items: FileItem[], field: SortField, dir: SortDirection, foldersFirst = true): FileItem[] {
  const m = dir === 'asc' ? 1 : -1;
  return [...items].sort((a, b) => {
    if (foldersFirst && a.type !== b.type) return a.type === 'folder' ? -1 : 1;
    let r = 0;
    switch (field) {
      case 'name':
        r = collator.compare(a.name, b.name);
        break;
      case 'size':
        r = (a.type === 'folder' ? a.itemCount ?? 0 : a.size) - (b.type === 'folder' ? b.itemCount ?? 0 : b.size);
        break;
      case 'modifiedAt':
        r = a.modifiedAt.localeCompare(b.modifiedAt);
        break;
      case 'type':
        r = collator.compare(typeLabel(a), typeLabel(b));
        break;
    }
    return (r || collator.compare(a.name, b.name)) * m;
  });
}

export function makeId(prefix: string): string {
  // crypto.randomUUID is unavailable on insecure (http LAN) origins, so build our own.
  const rnd = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}${rnd}`;
}
