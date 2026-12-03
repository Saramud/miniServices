/**
 * Two honest PDF compression modes.
 *
 * structure: re-saves objects with object streams. It never rasterises, so
 * text, links and accessibility survive, but it cannot promise a large gain.
 *
 * scan: renders every page to JPEG and rebuilds the PDF. This is only offered
 * as an explicit choice for scans; text, links, forms and signatures are lost.
 */

import { PDFDocument } from './vendor/pdf/pdf-lib.esm.min.js';
import { openPdfPreview } from './pdf-preview.js';
import { canvasToBlob } from './image-tools.js';
import { loadPdf } from './pdf-tools.js';

export const COMPRESS_ATTEMPTS = Object.freeze([
  { maxSide: 1600, quality: 0.78 },
  { maxSide: 1400, quality: 0.68 },
  { maxSide: 1200, quality: 0.58 },
  { maxSide: 1000, quality: 0.48 },
  { maxSide: 800, quality: 0.4 },
  { maxSide: 640, quality: 0.32 },
]);

export async function structuralCompress(bytes) {
  const { document } = await loadPdf(bytes);
  const output = await document.save({ useObjectStreams: true, addDefaultPage: false });
  return {
    bytes: output,
    pageCount: document.getPageCount(),
    mode: 'structure',
  };
}

export async function rasterCompress(bytes, {
  maxSide = 1400,
  quality = 0.68,
  onProgress = () => {},
  signal,
} = {}) {
  const { document: source } = await loadPdf(bytes);
  const preview = await openPdfPreview(new Blob([bytes], { type: 'application/pdf' }));
  const target = await PDFDocument.create();
  target.setProducer('miniServices');
  const pageCount = source.getPageCount();
  try {
    for (let index = 0; index < pageCount; index += 1) {
      if (signal?.aborted) throw new Error('cancelled');
      const canvas = document.createElement('canvas');
      try {
        await preview.renderPage(index + 1, canvas, {
          maxSide,
          maxPixels: 3_000_000,
        });
        const blob = await canvasToBlob(canvas, 'image/jpeg', quality);
        const image = await target.embedJpg(new Uint8Array(await blob.arrayBuffer()));
        const sourcePage = source.getPage(index);
        const size = sourcePage.getSize();
        const rotation = ((sourcePage.getRotation().angle % 360) + 360) % 360;
        const swap = rotation === 90 || rotation === 270;
        const pageWidth = swap ? size.height : size.width;
        const pageHeight = swap ? size.width : size.height;
        const page = target.addPage([pageWidth, pageHeight]);
        page.drawImage(image, { x: 0, y: 0, width: pageWidth, height: pageHeight });
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
      onProgress(index + 1, pageCount);
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    const output = await target.save({ useObjectStreams: true });
    return { bytes: output, pageCount: target.getPageCount(), mode: 'scan' };
  } finally {
    await preview.destroy();
  }
}

/**
 * Tries smaller scan settings until the target is met. Returns the smallest
 * attempt even when it misses the target; callers must not call that success.
 */
export async function compressScannedToTarget(bytes, {
  targetBytes = null,
  onAttempt = () => {},
  onProgress = () => {},
  signal,
} = {}) {
  let best = null;
  for (let index = 0; index < COMPRESS_ATTEMPTS.length; index += 1) {
    const attempt = COMPRESS_ATTEMPTS[index];
    onAttempt(index + 1, COMPRESS_ATTEMPTS.length, attempt);
    const result = await rasterCompress(bytes, {
      ...attempt,
      signal,
      onProgress: (page, pages) => onProgress(page, pages, attempt),
    });
    if (!best || result.bytes.length < best.bytes.length) best = result;
    if (targetBytes && result.bytes.length <= targetBytes) {
      return { ...result, reached: true, attempts: index + 1, targetBytes };
    }
    if (!targetBytes && index === 0) {
      return { ...result, reached: true, attempts: 1, targetBytes: null };
    }
  }
  return { ...best, reached: !targetBytes, attempts: COMPRESS_ATTEMPTS.length, targetBytes };
}
