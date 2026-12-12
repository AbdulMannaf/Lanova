/// <reference lib="webworker" />
/** Hashes files off the page's thread: { id, file } in, { id, progress } and { id, hash | error } out. */
import { sha256Blob } from './sha256';

const cancelled = new Set<number>();
self.onmessage = async (e: MessageEvent<{ id: number; file?: Blob; cancel?: boolean }>) => {
  const { id, file, cancel } = e.data;
  if (cancel) return void cancelled.add(id);
  try {
    let last = 0;
    const hash = await sha256Blob(file!, (done) => {
      if (Date.now() - last > 200) {
        last = Date.now();
        self.postMessage({ id, progress: done });
      }
    }, () => cancelled.has(id));
    self.postMessage({ id, hash });
  } catch (err) {
    self.postMessage({ id, error: String(err) });
  } finally {
    cancelled.delete(id);
  }
};
