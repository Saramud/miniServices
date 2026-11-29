/**
 * One-photo-per-page PDF geometry and composition.
 *
 * The PDF writer is the same dependency-free module used by the poster tool.
 * Every source JPEG is already rotated and white-flattened by the browser.
 */

import { PdfBuilder } from '../pechat-na-a4/lib/pdf.js';

export const PT_PER_MM = 72 / 25.4;
export const PHOTO_MARGIN_MM = 10;

export const PAPER_MM = Object.freeze({
  a4: Object.freeze({
    portrait: Object.freeze({ widthMm: 210, heightMm: 297 }),
    landscape: Object.freeze({ widthMm: 297, heightMm: 210 }),
  }),
  letter: Object.freeze({
    portrait: Object.freeze({ widthMm: 215.9, heightMm: 279.4 }),
    landscape: Object.freeze({ widthMm: 279.4, heightMm: 215.9 }),
  }),
});

export function mmToPt(mm) {
  return mm * PT_PER_MM;
}

export function pageOrientationFor(widthPx, heightPx) {
  return widthPx >= heightPx ? 'landscape' : 'portrait';
}

export function pageSizeMm(paper, orientation) {
  const sizes = PAPER_MM[paper] || PAPER_MM.a4;
  return sizes[orientation] || sizes.portrait;
}

/**
 * Contains the whole photo inside the printable area, centred.
 * The returned rectangle is relative to the page's top-left corner.
 */
export function fitPhotoRect({
  imageWidthPx,
  imageHeightPx,
  pageWidthMm,
  pageHeightMm,
  marginMm = PHOTO_MARGIN_MM,
}) {
  const contentWidthMm = pageWidthMm - marginMm * 2;
  const contentHeightMm = pageHeightMm - marginMm * 2;
  const scale = Math.min(
    contentWidthMm / imageWidthPx,
    contentHeightMm / imageHeightPx,
  );
  const widthMm = imageWidthPx * scale;
  const heightMm = imageHeightPx * scale;

  return {
    xMm: (pageWidthMm - widthMm) / 2,
    yMm: (pageHeightMm - heightMm) / 2,
    widthMm,
    heightMm,
    scale,
  };
}

function imagePageContent(rect, pageHeightMm) {
  const xPt = mmToPt(rect.xMm);
  const yPt = pageHeightMm * PT_PER_MM - mmToPt(rect.yMm + rect.heightMm);
  return [
    'q',
    `${mmToPt(rect.widthMm)} 0 0 ${mmToPt(rect.heightMm)} ${xPt} ${yPt} cm`,
    '/Im Do',
    'Q',
  ].join('\n');
}

/**
 * @param {object} input
 * @param {{jpeg: {bytes: Uint8Array, widthPx: number, heightPx: number}}[]} input.photos
 * @param {'a4'|'letter'} [input.paper]
 * @param {number} [input.marginMm]
 * @param {string} [input.title]
 */
export function buildPhotoPdf({
  photos,
  paper = 'a4',
  marginMm = PHOTO_MARGIN_MM,
  title = 'miniServices photos',
}) {
  if (!Array.isArray(photos) || photos.length === 0) {
    throw new Error('PDF: no photos supplied.');
  }

  const pdf = new PdfBuilder({ title });

  for (const photo of photos) {
    const jpeg = photo?.jpeg;
    if (
      !jpeg?.bytes ||
      !Number.isInteger(jpeg.widthPx) ||
      !Number.isInteger(jpeg.heightPx)
    ) {
      throw new Error('PDF: a photo is missing its JPEG bytes.');
    }

    const orientation = pageOrientationFor(jpeg.widthPx, jpeg.heightPx);
    const page = pageSizeMm(paper, orientation);
    const rect = fitPhotoRect({
      imageWidthPx: jpeg.widthPx,
      imageHeightPx: jpeg.heightPx,
      pageWidthMm: page.widthMm,
      pageHeightMm: page.heightMm,
      marginMm,
    });
    const imageId = pdf.addJpegImage(jpeg.bytes, {
      width: jpeg.widthPx,
      height: jpeg.heightPx,
    });

    pdf.addPage({
      widthPt: mmToPt(page.widthMm),
      heightPt: mmToPt(page.heightMm),
      content: imagePageContent(rect, page.heightMm),
      xobjects: { Im: imageId },
    });
  }

  return pdf.toUint8Array();
}

export function photoPagePlan(photos, paper = 'a4', marginMm = PHOTO_MARGIN_MM) {
  return photos.map((photo, index) => {
    const widthPx = photo.widthPx;
    const heightPx = photo.heightPx;
    const orientation = pageOrientationFor(widthPx, heightPx);
    const page = pageSizeMm(paper, orientation);
    return {
      index: index + 1,
      orientation,
      paper,
      pageWidthMm: page.widthMm,
      pageHeightMm: page.heightMm,
      rect: fitPhotoRect({
        imageWidthPx: widthPx,
        imageHeightPx: heightPx,
        pageWidthMm: page.widthMm,
        pageHeightMm: page.heightMm,
        marginMm,
      }),
    };
  });
}
