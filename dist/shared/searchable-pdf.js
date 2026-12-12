import { PHOTO_MARGIN_MM, pageOrientationFor, pageSizeMm, fitPhotoRect, mmToPt } from './photo-pdf.js';
export const MAX_SEARCHABLE_WORDS = 20_000;
/** OCR coordinates are measured on the already rectified, oriented JPEG. */
export function wordPlacement(bbox, imageWidth, imageHeight, rect, pageHeightMM) {
  const { x0, y0, x1, y1 } = bbox || {};
  if (![x0, y0, x1, y1].every(Number.isFinite) || x0 < 0 || y0 < 0 || x1 > imageWidth || y1 > imageHeight || x1 <= x0 || y1 <= y0) throw new Error('ocr-box');
  return {
    x: mmToPt(rect.xMm + x0 / imageWidth * rect.widthMm),
    top: mmToPt(pageHeightMM - rect.yMm - y0 / imageHeight * rect.heightMm),
    width: mmToPt((x1 - x0) / imageWidth * rect.widthMm),
    height: mmToPt((y1 - y0) / imageHeight * rect.heightMm),
  };
}
export async function buildSearchablePhotoPdf(photos, { signal } = {}) {
  signal?.throwIfAborted();
  const [pdf, { default: fontkit }, response] = await Promise.all([
    import('./vendor/pdf/pdf-lib.esm.min.js'), import('./vendor/searchable-pdf/fontkit.es.min.js'),
    fetch(new URL('./vendor/searchable-pdf/NotoSans-Regular.ttf', import.meta.url), { signal }),
  ]);
  if (!response.ok) throw new Error('font');
  const fontBytes = await response.arrayBuffer(); signal?.throwIfAborted();
  const document = await pdf.PDFDocument.create(); document.registerFontkit(fontkit);
  const font = await document.embedFont(fontBytes, { subset: true }); let wordCount = 0;
  document.setTitle('miniServices searchable scanned document');
  for (const photo of photos) {
    signal?.throwIfAborted();
    const { jpeg, words = [] } = photo;
    wordCount += words.length; if (wordCount > MAX_SEARCHABLE_WORDS) throw new Error('ocr-limit');
    const paper = pageSizeMm('a4', pageOrientationFor(jpeg.widthPx, jpeg.heightPx));
    const rect = fitPhotoRect({ imageWidthPx: jpeg.widthPx, imageHeightPx: jpeg.heightPx, pageWidthMm: paper.widthMm, pageHeightMm: paper.heightMm, marginMm: PHOTO_MARGIN_MM });
    const page = document.addPage([mmToPt(paper.widthMm), mmToPt(paper.heightMm)]);
    const image = await document.embedJpg(jpeg.bytes); signal?.throwIfAborted();
    page.drawImage(image, { x: mmToPt(rect.xMm), y: mmToPt(paper.heightMm - rect.yMm - rect.heightMm), width: mmToPt(rect.widthMm), height: mmToPt(rect.heightMm) });
    const fontKey = page.node.newFontDictionary(font.name, font.ref);
    for (const word of words) {
      const text = String(word.text || '').trim(); if (!text) continue;
      const placement = wordPlacement(word.bbox, jpeg.widthPx, jpeg.heightPx, rect, paper.heightMm);
      const size = font.sizeAtHeight(placement.height);
      const naturalWidth = font.widthOfTextAtSize(text, size); if (!(naturalWidth > 0)) continue;
      const y = placement.top - font.heightAtSize(size, { descender: false });
      page.pushOperators(pdf.pushGraphicsState(), pdf.beginText(), pdf.setTextRenderingMode(pdf.TextRenderingMode.Invisible), pdf.setFontAndSize(fontKey, size), pdf.setCharacterSqueeze(100 * placement.width / naturalWidth), pdf.setTextMatrix(1, 0, 0, 1, placement.x, y), pdf.showText(font.encodeText(text + ' ')), pdf.endText(), pdf.popGraphicsState());
    }
  }
  signal?.throwIfAborted(); const bytes = await document.save(); signal?.throwIfAborted();
  return new Blob([bytes], { type: 'application/pdf' });
}
