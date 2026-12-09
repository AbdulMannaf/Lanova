/**
 * HEIC/HEIF (iPhone photos) for browsers that cannot show them: only Safari decodes HEIC itself.
 * The decoder (libheif compiled to WebAssembly, about 3 MB) is loaded the first time it is
 * needed and never for other files. Images are decoded in the browser; nothing is sent anywhere.
 */
export const isHeicName = (name: string) => /\.(heic|heif)$/i.test(name);

const decoder = () => import('heic-to/csp').then((m) => m.heicTo);

async function fetchBlob(url: string, signal?: AbortSignal) {
  const res = await fetch(url, { credentials: 'same-origin', signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.blob();
}

/**
 * The full image, decoded to pixels (no JPEG step, so nothing is lost), for the preview. Only the
 * last few stay in memory: a 12 MP photo needs about 48 MB.
 */
const bitmaps = new Map<string, Promise<ImageBitmap>>();
export function heicBitmap(url: string): Promise<ImageBitmap> {
  let p = bitmaps.get(url);
  if (p) {
    bitmaps.delete(url); // most recently used last
    bitmaps.set(url, p);
    return p;
  }
  p = (async () => (await decoder())({ blob: await fetchBlob(url), type: 'bitmap' }))();
  p.catch(() => bitmaps.delete(url));
  bitmaps.set(url, p);
  if (bitmaps.size > 3) {
    const [oldest, op] = bitmaps.entries().next().value as [string, Promise<ImageBitmap>];
    bitmaps.delete(oldest);
    op.then((b) => b.close(), () => {});
  }
  return p;
}

// Thumbnails the host could not make: decoded here, two at a time, scaled down and kept as small
// JPEG object URLs for this page load. Files above MAX_BYTES are left as icons.
const MAX_BYTES = 40 * 1024 * 1024;
const thumbs = new Map<string, Promise<string>>();
let running = 0;
const waiting: (() => void)[] = [];
const slot = () => (running < 2 ? (running++, Promise.resolve()) : new Promise<void>((r) => waiting.push(() => (running++, r()))));
const done = () => {
  running--;
  waiting.shift()?.();
};

export function heicThumbnail(url: string, size: number, bytes: number): Promise<string> {
  const key = `${url}#${size}`;
  let p = thumbs.get(key);
  if (p) return p;
  p = (async () => {
    if (bytes > MAX_BYTES) throw new Error('too large');
    await slot();
    try {
      const bmp = await (await decoder())({ blob: await fetchBlob(url), type: 'bitmap' });
      const k = Math.min(1, size / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(bmp.width * k));
      c.height = Math.max(1, Math.round(bmp.height * k));
      c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
      bmp.close();
      const out = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.85));
      if (!out) throw new Error('encode failed');
      return URL.createObjectURL(out);
    } finally {
      done();
    }
  })();
  thumbs.set(key, p);
  return p;
}
