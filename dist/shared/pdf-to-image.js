/**
 * Renders selected PDF pages to JPG/PNG with PDF.js.
 * This is a page render, not an extraction of original embedded photos.
 */

import { canvasToBlob, extensionForType, mimeForFormat, sanitizeFileBase } from './image-tools.js';
import { openPdfPreview } from './pdf-preview.js';
import { parseRanges } from './pdf-tools.js';

export const PDF_IMAGE_MODES = Object.freeze({
  normal: { maxSide: 1600, maxPixels: 1_200_000, label: 'Normal' },
  print: { maxSide: 2400, maxPixels: 2_400_000, label: 'Print' },
});

export function expandPageSelection(text, pageCount, { all = false } = {}) {
  if (all) return Array.from({ length: pageCount }, (_, index) => index + 1);
  const ranges = parseRanges(text, pageCount);
  const pages = [];
  for (const { start, end } of ranges) {
    for (let page = start; page <= end; page += 1) pages.push(page);
  }
  return pages;
}

export function pdfImageName(base, page, format, totalPages = null) {
  const width = String(totalPages || page).length > 2 ? 4 : 2;
  return `${sanitizeFileBase(base, 'document')}-${String(page).padStart(width, '0')}.${extensionForType(mimeForFormat(format))}`;
}

export async function renderPdfPages(blob, pages, {
  format = 'jpeg',
  quality = 0.9,
  mode = 'normal',
  onProgress = () => {},
  signal,
} = {}) {
  const settings = PDF_IMAGE_MODES[mode] || PDF_IMAGE_MODES.normal;
  const preview = await openPdfPreview(blob);
  const images = [];
  const errors = [];
  try {
    for (let index = 0; index < pages.length; index += 1) {
      if (signal?.aborted) throw new Error('cancelled');
      const page = pages[index];
      const canvas = document.createElement('canvas');
      try {
        const size = await preview.renderPage(page, canvas, {
          maxSide: settings.maxSide,
          maxPixels: settings.maxPixels,
        });
        const out = await canvasToBlob(canvas, mimeForFormat(format), quality);
        const actualType = out.type;
        const expected = mimeForFormat(format);
        if (actualType !== expected) {
          throw new Error('encoder-mismatch');
        }
        images.push({
          page,
          blob: out.type === expected ? out : new Blob([out], { type: expected }),
          width: size.width,
          height: size.height,
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        errors.push({ page, message: error?.message || 'render' });
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
      onProgress(index + 1, pages.length);
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  } finally {
    await preview.destroy();
  }
  return { images, errors };
}
