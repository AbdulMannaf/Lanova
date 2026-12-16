/**
 * Decides, before anything loads, how (and whether) this browser can preview a file: natively
 * (image, video, audio, PDF, text), with a bundled viewer (Word, spreadsheets, TIFF), or not at
 * all. Takes the browser's media support and the device into account (large files on small or
 * low-memory devices are not opened in the browser). When the answer is "no", the preview shows
 * the "no preview" card with Download instead of an error.
 */
import type { FileItem, FileKind } from '../types';
import { getExtension, getFileKind } from './files';

export type RichFormat = 'docx' | 'xlsx' | 'csv' | 'tsv' | 'tiff';
export type PreviewPlan = { mode: 'service'; kind: FileKind } | { mode: 'rich'; format: RichFormat } | { mode: 'none'; reason: 'type' | 'tooLarge' | 'format' };

const RICH: Record<string, RichFormat> = { docx: 'docx', docm: 'docx', xlsx: 'xlsx', xlsm: 'xlsx', csv: 'csv', tsv: 'tsv', tif: 'tiff', tiff: 'tiff' };
const RICH_MIME: Record<string, RichFormat> = {
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'text/csv': 'csv',
  'text/tab-separated-values': 'tsv',
  'image/tiff': 'tiff',
};
const NATIVE: FileKind[] = ['image', 'video', 'audio', 'pdf', 'text', 'code'];

const MB = 1024 * 1024;
/** Largest file each viewer opens on a capable device (halved on small or low-memory ones). */
const LIMIT: Record<string, number> = { text: 25 * MB, code: 25 * MB, docx: 60 * MB, xlsx: 40 * MB, csv: 40 * MB, tsv: 40 * MB, tiff: 150 * MB, image: 400 * MB };

function deviceFactor() {
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const small = typeof window !== 'undefined' && Math.min(window.screen?.width ?? 1024, window.innerWidth) < 640;
  return (mem !== undefined && mem <= 2) || small ? 0.5 : 1;
}

/** Media types this browser says it cannot play at all ('' from canPlayType). */
function unplayable(kind: 'video' | 'audio', mime?: string) {
  if (!mime || mime === 'application/octet-stream') return false;
  try {
    return document.createElement(kind).canPlayType(mime) === '';
  } catch {
    return false;
  }
}

/**
 * The plan for a file. `as` previews the content as another type (when it does not match the
 * extension) without renaming it: the detected extension and MIME type.
 */
export function previewPlan(item: FileItem, mock: boolean, as?: { extension: string; mimeType: string }, hasBytes = true): PreviewPlan {
  if (item.type !== 'file') return { mode: 'none', reason: 'type' };
  const probe = as ? { ...item, name: `x.${as.extension}`, extension: as.extension, mimeType: as.mimeType } : item;
  const ext = (probe.extension ?? getExtension(probe.name) ?? '').toLowerCase();
  const rich = RICH[ext] ?? RICH_MIME[probe.mimeType ?? ''];
  const f = deviceFactor();
  const tooBig = (key: string) => LIMIT[key] !== undefined && item.size > LIMIT[key] * f;
  // The demo has no real bytes for its sample files: they keep their simulated previews.
  if (rich && hasBytes) {
    if (tooBig(rich)) return { mode: 'none', reason: 'tooLarge' };
    return { mode: 'rich', format: rich };
  }
  const kind = getFileKind(probe);
  if (mock && ['spreadsheet', 'document'].includes(kind)) return { mode: 'service', kind };
  if (!NATIVE.includes(kind)) return { mode: 'none', reason: 'type' };
  if (tooBig(kind)) return { mode: 'none', reason: 'tooLarge' };
  // Audio containers browsers rarely play. QuickTime (.mov) usually holds the same streams as
  // MP4, so it is checked as MP4.
  const mime = ext === 'mov' || probe.mimeType === 'video/quicktime' ? 'video/mp4' : probe.mimeType;
  // Videos always go to the player: one the browser cannot play is converted by a host that can
  // (docs/API.md "Video streaming"); the player says so when the host cannot either.
  if (kind === 'audio' && !mock && unplayable(kind, mime)) return { mode: 'none', reason: 'format' };
  return { mode: 'service', kind };
}
