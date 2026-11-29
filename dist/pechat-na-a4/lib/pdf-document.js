import { labelPlacementMm, mmToPt } from './layout.js';
import { artworkPageContent, calibrationPageContent } from './pdf-content.js';
import { PdfBuilder } from './pdf.js';

function addJpeg(pdf, image) {
  if (!image || !image.bytes) {
    throw new Error('PDF: не хватает JPEG-изображения для страницы.');
  }
  return pdf.addJpegImage(image.bytes, {
    width: image.widthPx,
    height: image.heightPx,
  });
}

/**
 * Composes the final PDF from geometry and prepared JPEG images.
 *
 * @param {object} input
 * @param {object} input.layout result of computeLayout()
 * @param {{bytes: Uint8Array, widthPx: number, heightPx: number}} input.imageJpeg
 * @param {{bytes: Uint8Array, widthPx: number, heightPx: number}[]} input.labels
 * @param {{title: object, hint: object}} [input.calibrationLabels]
 * @param {string} [input.title] localized PDF metadata title
 */
export function composePdf({
  layout,
  imageJpeg,
  labels,
  calibrationLabels = null,
  title = 'Печать на A4',
}) {
  if (!layout || !Array.isArray(layout.tiles)) {
    throw new Error('PDF: нет рассчитанной раскладки.');
  }
  if (layout.tiles.length !== labels.length) {
    throw new Error('PDF: число меток не совпадает с числом листов.');
  }

  const pdf = new PdfBuilder({ title });
  const imageId = addJpeg(pdf, imageJpeg);
  const widthPt = mmToPt(layout.page.widthMm);
  const heightPt = mmToPt(layout.page.heightMm);

  if (layout.calibrationPage) {
    if (!calibrationLabels?.title || !calibrationLabels?.hint) {
      throw new Error('PDF: не хватает изображений для калибровочной страницы.');
    }
    const titleId = addJpeg(pdf, calibrationLabels.title);
    const hintId = addJpeg(pdf, calibrationLabels.hint);

    pdf.addPage({
      widthPt,
      heightPt,
      content: calibrationPageContent(layout),
      xobjects: { LbT: titleId, LbH: hintId },
    });
  }

  layout.tiles.forEach((tile, index) => {
    const labelId = addJpeg(pdf, labels[index]);
    pdf.addPage({
      widthPt,
      heightPt,
      content: artworkPageContent(layout, tile),
      xobjects: { Im: imageId, Lb: labelId },
    });
  });

  return pdf.toUint8Array();
}

export function pdfLabelPlacement(layout) {
  return labelPlacementMm(layout);
}
