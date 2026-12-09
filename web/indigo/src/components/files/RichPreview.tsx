/// <reference path="./utif.d.ts" />
/**
 * Browser-side previews for everyday formats the browser cannot show by itself: Word documents
 * (docx-preview), spreadsheets (read-excel-file for .xlsx, a small parser for .csv/.tsv) and TIFF
 * images (UTIF). The file is read from its content URL; the host is not involved. Loaded lazily,
 * so the libraries only download when such a file is opened. Any failure calls onError, and the
 * preview then shows the "no preview" card with Download.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '../../utils/format';
import { LoadingState } from '../common/ui';
import { useT } from '../../i18n';
import type { RichFormat } from '../../utils/previewSupport';

/** Rows shown at most, so very large sheets stay responsive. */
const MAX_ROWS = 2000;
const MAX_COLS = 200;

async function bytes(url: string) {
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.arrayBuffer();
}

/** RFC 4180-style parsing: quoted fields, doubled quotes, newlines inside quotes. */
function parseDelimited(text: string, sep: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let f = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') (f += '"'), i++;
      else if (c === '"') q = false;
      else f += c;
    } else if (c === '"' && f === '') q = true;
    else if (c === sep) row.push(f), (f = '');
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(f), rows.push(row), (row = []), (f = '');
      if (rows.length >= MAX_ROWS) return rows;
    } else f += c;
  }
  if (f !== '' || row.length) row.push(f), rows.push(row);
  return rows;
}

const colName = (i: number) => {
  let s = '';
  for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
};

const cellText = (v: unknown) => (v == null ? '' : v instanceof Date ? v.toLocaleString() : String(v));

function Table({ rows }: { rows: unknown[][] }) {
  const cols = Math.min(MAX_COLS, rows.reduce((n, r) => Math.max(n, r.length), 0));
  return (
    <table className="mx-auto border-collapse bg-white text-[12.5px] text-zinc-800 shadow-2xl">
      <thead className="sticky top-0">
        <tr>
          <th className="w-10 border border-zinc-200 bg-zinc-100 px-2 py-1" />
          {Array.from({ length: cols }, (_, i) => (
            <th key={i} className="border border-zinc-200 bg-zinc-100 px-3 py-1 font-medium text-zinc-500">{colName(i)}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.slice(0, MAX_ROWS).map((r, i) => (
          <tr key={i}>
            <td className="border border-zinc-200 bg-zinc-50 px-2 py-1 text-center text-zinc-400 tabular-nums">{i + 1}</td>
            {Array.from({ length: cols }, (_, j) => {
              const v = r[j];
              return (
                <td key={j} className={cn('max-w-[28rem] truncate border border-zinc-200 px-3 py-1', typeof v === 'number' && 'text-right tabular-nums')} title={cellText(v)}>
                  {cellText(v)}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function SheetView({ url, format, onError }: { url: string; format: 'xlsx' | 'csv' | 'tsv'; onError: () => void }) {
  const { t } = useT();
  const [sheets, setSheets] = useState<{ name: string; rows: unknown[][] }[] | null>(null);
  const [active, setActive] = useState(0);
  useEffect(() => {
    let live = true;
    (async () => {
      const buf = await bytes(url);
      if (format === 'xlsx') {
        const { default: readXlsx } = await import('read-excel-file/browser');
        const all = await readXlsx(new Blob([buf]));
        return all.map((s) => ({ name: s.sheet, rows: s.data as unknown[][] }));
      }
      const text = new TextDecoder().decode(buf);
      return [{ name: '', rows: parseDelimited(text, format === 'tsv' ? '\t' : text.indexOf(';') > -1 && text.indexOf(',') === -1 ? ';' : ',') }];
    })()
      .then((s) => live && setSheets(s))
      .catch(() => live && onError());
    return () => {
      live = false;
    };
  }, [url, format, onError]);
  if (!sheets) return <div className="h-full text-white/70"><LoadingState label={t('files.preview.loading')} /></div>;
  const sheet = sheets[active] ?? sheets[0];
  const truncated = sheet.rows.length >= MAX_ROWS;
  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-auto p-4">
        <Table rows={sheet.rows} />
      </div>
      {(sheets.length > 1 || truncated) && (
        <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-t border-white/10 px-3 py-1.5 text-[12px]" role="tablist" aria-label={t('files.preview.sheets')}>
          {sheets.length > 1 &&
            sheets.map((s, i) => (
              <button key={i} type="button" role="tab" aria-selected={i === active} onClick={() => setActive(i)} className={cn('shrink-0 rounded px-2.5 py-1 text-white/70 hover:bg-white/10', i === active && 'bg-white/15 text-white')}>
                {s.name || t('files.preview.sheet', { index: i + 1 })}
              </button>
            ))}
          {truncated && <span className="ml-auto shrink-0 text-white/50">{t('files.preview.firstRows', { count: MAX_ROWS })}</span>}
        </div>
      )}
    </div>
  );
}

function DocxView({ url, onError }: { url: string; onError: () => void }) {
  const { t } = useT();
  const host = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    setReady(false);
    (async () => {
      const [buf, { renderAsync }] = await Promise.all([bytes(url), import('docx-preview')]);
      if (!live || !host.current) return;
      host.current.replaceChildren();
      await renderAsync(buf, host.current, undefined, { inWrapper: true, ignoreLastRenderedPageBreak: true, breakPages: true, useBase64URL: true });
      if (live) setReady(true);
    })().catch(() => live && onError());
    return () => {
      live = false;
    };
  }, [url, onError]);
  return (
    <div className="relative h-full overflow-auto">
      {!ready && <div className="absolute inset-0 text-white/70"><LoadingState label={t('files.preview.loading')} /></div>}
      {/* docx-preview lays out pages at their real width; phones scroll sideways. */}
      <div ref={host} className="docx-host min-w-fit [&_.docx-wrapper]:bg-transparent [&_.docx-wrapper]:p-4 md:[&_.docx-wrapper]:p-8" />
    </div>
  );
}

function TiffView({ url, image, onError }: { url: string; image: (src: string) => ReactNode; onError: () => void }) {
  const { t } = useT();
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let made: string | null = null;
    (async () => {
      const [buf, { default: UTIF }] = await Promise.all([bytes(url), import('utif')]);
      const ifd = UTIF.decode(buf)[0];
      if (!ifd) throw new Error('empty');
      UTIF.decodeImage(buf, ifd);
      const rgba = UTIF.toRGBA8(ifd);
      const c = document.createElement('canvas');
      c.width = ifd.width;
      c.height = ifd.height;
      c.getContext('2d')!.putImageData(new ImageData(Uint8ClampedArray.from(rgba), ifd.width, ifd.height), 0, 0);
      // PNG keeps every pixel (no lossy step).
      const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
      if (!blob) throw new Error('encode');
      made = URL.createObjectURL(blob);
      if (live) setSrc(made);
    })().catch(() => live && onError());
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [url, onError]);
  if (!src) return <div className="h-full text-white/70"><LoadingState label={t('files.preview.loading')} /></div>;
  return image(src);
}

export default function RichPreview({ format, url, image, onError }: { format: RichFormat; url: string; image: (src: string) => ReactNode; onError: () => void }) {
  if (format === 'docx') return <DocxView url={url} onError={onError} />;
  if (format === 'tiff') return <TiffView url={url} image={image} onError={onError} />;
  return <SheetView url={url} format={format} onError={onError} />;
}
