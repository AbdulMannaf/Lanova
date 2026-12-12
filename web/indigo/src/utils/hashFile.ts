/** SHA-256 of a local file in a background worker (falls back to the page when workers fail). */
import { sha256Blob } from './sha256';

let worker: Worker | null = null;
let next = 0;
const waiting = new Map<number, { resolve: (h: string) => void; reject: (e: unknown) => void; progress?: (n: number) => void }>();

function getWorker(): Worker | null {
  if (worker) return worker;
  try {
    worker = new Worker(new URL('./hashWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ id: number; progress?: number; hash?: string; error?: string }>) => {
      const w = waiting.get(e.data.id);
      if (!w) return;
      if (e.data.progress !== undefined) return w.progress?.(e.data.progress);
      waiting.delete(e.data.id);
      if (e.data.hash) w.resolve(e.data.hash);
      else w.reject(new Error(e.data.error));
    };
    return worker;
  } catch {
    return null;
  }
}

export function hashFile(file: Blob, onProgress?: (bytes: number) => void, signal?: AbortSignal): Promise<string> {
  const w = getWorker();
  if (!w) return sha256Blob(file, onProgress, () => !!signal?.aborted);
  const id = ++next;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject, progress: onProgress });
    signal?.addEventListener('abort', () => {
      w.postMessage({ id, cancel: true });
      waiting.delete(id);
      reject(new DOMException('Aborted', 'AbortError'));
    });
    w.postMessage({ id, file });
  });
}
