/**
 * HEIC/HEIF (iPhone photos) for browsers that cannot show them: only Safari decodes HEIC itself.
 * The decoder (libheif compiled to WebAssembly, about 3 MB) is loaded the first time it is
 * needed and never for other files. Images are decoded in the browser; nothing is sent anywhere.
 */
export const isHeicName = (name: string) => /\.(heic|heif)$/i.test(name);

const cache = new Map<string, Promise<string>>();

/** An object URL of a JPEG made from the HEIC at `url`; one decode per URL and page load. */
export function heicToObjectUrl(url: string): Promise<string> {
  let p = cache.get(url);
  if (!p) {
    p = (async () => {
      const res = await fetch(url, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const { heicTo } = await import('heic-to/csp');
      return URL.createObjectURL(await heicTo({ blob, type: 'image/jpeg', quality: 0.92 }));
    })();
    p.catch(() => cache.delete(url));
    cache.set(url, p);
    // Keep memory bounded: forget (and release) the oldest decoded images.
    if (cache.size > 12) {
      const [oldest, op] = cache.entries().next().value as [string, Promise<string>];
      cache.delete(oldest);
      op.then(URL.revokeObjectURL, () => {});
    }
  }
  return p;
}
