/**
 * Lazy PDF.js loader. Only reached through dynamic import(), so PDF.js stays out of the main bundle.
 *
 * - Legacy build: works on older mobile Safari / Android WebViews used for LAN access.
 * - Worker is bundled locally (Vite `?url`), served from 'self': fits `worker-src 'self' blob:`.
 * - No eval, no WebAssembly (CSP has neither 'unsafe-eval' nor 'wasm-unsafe-eval'), no XFA scripting.
 */
import type { PDFDocumentLoadingTask } from 'pdfjs-dist';

type PdfJs = typeof import('pdfjs-dist');

let lib: Promise<PdfJs> | null = null;

export function loadPdfJs(): Promise<PdfJs> {
  return (lib ??= Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs') as Promise<PdfJs>,
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url').then((m: { default: string }) => m.default),
  ])
    .then(([pdfjs, workerSrc]) => {
      pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
      return pdfjs;
    })
    .catch((e) => {
      lib = null;
      throw e;
    }));
}

export async function openPdf(url: string): Promise<PDFDocumentLoadingTask> {
  const pdfjs = await loadPdfJs();
  const params = {
    url,
    withCredentials: true, // same-origin session cookie
    isEvalSupported: false, // ignored by PDF.js versions that no longer use eval
    useWasm: false,
    enableXfa: false,
    stopAtErrors: false,
  };
  return pdfjs.getDocument(params as Parameters<PdfJs['getDocument']>[0]);
}
