/**
 * Local PDF.js preview.
 *
 * PDF.js is loaded only when thumbnails are needed. Bytes are copied before
 * handing them to the worker because PDF.js transfers its input buffer. The
 * worker, CMaps, standard fonts and WASM decoders all stay on this origin.
 */

import { MAX_PDF_PAGE_PIXELS } from './pdf-limits.js';

let pdfjsPromise;

async function getPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('./vendor/pdf/pdf.min.mjs').then((module) => {
      const pdfjs = module.default || module;
      pdfjs.GlobalWorkerOptions.workerSrc = new URL(
        './vendor/pdf/pdf.worker.min.mjs',
        import.meta.url,
      ).href;
      return pdfjs;
    }).catch((error) => {
      pdfjsPromise = null;
      throw error;
    });
  }
  return pdfjsPromise;
}

function assetUrl(path) {
  return new URL(`./vendor/pdf/${path}`, import.meta.url).href;
}

export async function openPdfPreview(blob, { password, signal } = {}) {
  signal?.throwIfAborted();
  const pdfjs = await getPdfjs();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  signal?.throwIfAborted();
  const loadingTask = pdfjs.getDocument({
    data: bytes,
    password,
    isEvalSupported: false,
    disableAutoFetch: true,
    disableStream: true,
    cMapUrl: assetUrl('cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: assetUrl('standard_fonts/'),
    wasmUrl: assetUrl('wasm/'),
    iccUrl: assetUrl('iccs/'),
    verbosity: 0,
  });
  const abort = () => { void loadingTask.destroy(); };
  signal?.addEventListener('abort', abort, { once: true });
  let document;
  try {
    document = await loadingTask.promise;
  } catch (error) {
    signal?.removeEventListener('abort', abort);
    try { await loadingTask.destroy(); } catch { /* loading already failed */ }
    throw new Error(`preview:${error?.name || 'failed'}`);
  }

  let activeTask = null;
  let destroyed = false;

  async function renderPage(pageNumber, canvas, {
    maxSide = 240,
    rotation = 0,
    maxPixels = MAX_PDF_PAGE_PIXELS,
  } = {}) {
    if (destroyed) throw new Error('preview:destroyed');
    if (activeTask) {
      try {
        activeTask.cancel();
      } catch {
        /* already finished */
      }
      activeTask = null;
    }
    const page = await document.getPage(pageNumber);
    if (destroyed) throw new Error('preview:destroyed');
    const base = page.getViewport({ scale: 1, rotation: (page.rotate + rotation) % 360 });
    const side = Math.max(1, Math.min(maxSide, 3200));
    const scale = Math.min(side / base.width, side / base.height);
    let viewport = page.getViewport({ scale, rotation: (page.rotate + rotation) % 360 });
    const pixels = viewport.width * viewport.height;
    if (pixels > maxPixels) {
      viewport = page.getViewport({
        scale: scale * Math.sqrt(maxPixels / pixels),
        rotation: (page.rotate + rotation) % 360,
      });
    }
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('preview:canvas');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);

    const task = page.render({ canvasContext: context, viewport, intent: 'display' });
    activeTask = task;
    try {
      await task.promise;
    } finally {
      if (activeTask === task) activeTask = null;
      page.cleanup();
    }
    return {
      width: canvas.width,
      height: canvas.height,
      toPdfPoint: (x, y) => viewport.convertToPdfPoint(x, y),
    };
  }

  async function getText(pageNumber) {
    if (destroyed) throw new Error('preview:destroyed');
    if (!canExtractText) throw new Error('permissions');
    const page = await document.getPage(pageNumber);
    const content = await page.getTextContent();
    const text = content.items.map((item) => item.str + (item.hasEOL ? '\n' : ' ')).join('').trim();
    page.cleanup();
    return text;
  }

  async function destroy() {
    signal?.removeEventListener('abort', abort);
    destroyed = true;
    if (activeTask) {
      try {
        activeTask.cancel();
      } catch {
        /* already finished */
      }
      activeTask = null;
    }
    try {
      await document.destroy();
    } catch {
      /* the worker may already be gone */
    }
    try {
      loadingTask.destroy();
    } catch {
      /* already destroyed */
    }
  }

  const permissions = await document.getPermissions();
  const canExtractText = !permissions || permissions.has(pdfjs.PermissionFlag.COPY);
  return { pageCount: document.numPages, canExtractText, renderPage, getText, destroy };
}

export async function renderPdfThumbnail(blob, pageNumber, { maxSide = 220 } = {}) {
  const preview = await openPdfPreview(blob);
  const canvas = document.createElement('canvas');
  try {
    const size = await preview.renderPage(pageNumber, canvas, { maxSide });
    return { canvas, ...size };
  } finally {
    await preview.destroy();
  }
}
