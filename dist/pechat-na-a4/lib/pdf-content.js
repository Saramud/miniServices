import {
  CALIBRATION_SQUARE_MM,
  calibrationGeometry,
  labelPlacementMm,
  mmToPt,
  pdfPlacement,
} from './layout.js';
import { formatPdfNumber as n } from './pdf.js';

function labelMatrix(placement, pageHeightPt) {
  return {
    xPt: mmToPt(placement.xMm),
    yPt: pageHeightPt - mmToPt(placement.yMm + placement.heightMm),
    widthPt: mmToPt(placement.widthMm),
    heightPt: mmToPt(placement.heightMm),
  };
}

function drawImage(name, matrix) {
  return [
    'q',
    `${n(matrix.widthPt)} 0 0 ${n(matrix.heightPt)} ${n(matrix.xPt)} ${n(matrix.yPt)} cm`,
    `/${name} Do`,
    'Q',
  ].join('\n');
}

/**
 * Page content for a normal artwork sheet.
 * The image is clipped to the tile, crop marks live outside it, and the
 * assembly label sits in the top page margin.
 */
export function artworkPageContent(layout, tile) {
  const placement = pdfPlacement(layout, tile);
  const label = labelMatrix(placement.label, placement.pageHeightPt);

  const markPath = placement.marks
    .map(
      (mark) =>
        `${n(mark.x1Pt)} ${n(mark.y1Pt)} m ${n(mark.x2Pt)} ${n(mark.y2Pt)} l`,
    )
    .join('\n');

  return [
    'q',
    `${n(placement.clip.xPt)} ${n(placement.clip.yPt)} ${n(placement.clip.widthPt)} ${n(placement.clip.heightPt)} re W n`,
    'q',
    `${n(placement.image.a)} ${n(placement.image.b)} ${n(placement.image.c)} ${n(placement.image.d)} ${n(placement.image.e)} ${n(placement.image.f)} cm`,
    '/Im Do',
    'Q',
    'Q',
    'q',
    `${n(0.45)} w`,
    '0.06 0.10 0.20 RG',
    markPath,
    'S',
    'Q',
    drawImage('Lb', label),
  ].join('\n');
}

/**
 * Page content for the optional calibration sheet. The square is filled, not
 * stroked, so its outer edges are exactly 50 mm. It is a separate page and
 * therefore can never cover the artwork.
 */
export function calibrationPageContent(layout) {
  const geometry = calibrationGeometry(layout);
  const pageHeightPt = mmToPt(layout.page.heightMm);
  const square = geometry.square;
  const xPt = mmToPt(square.xMm);
  const yPt = pageHeightPt - mmToPt(square.yMm + square.heightMm);
  const sizePt = mmToPt(square.widthMm);
  const insetPt = mmToPt(0.5);
  const crosshalfPt = mmToPt(7);
  const centerXPt = xPt + sizePt / 2;
  const centerYPt = yPt + sizePt / 2;

  const titleMatrix = labelMatrix(geometry.title, pageHeightPt);
  const hintMatrix = labelMatrix(geometry.hint, pageHeightPt);

  return [
    'q',
    '0.88 g',
    `${n(xPt)} ${n(yPt)} ${n(sizePt)} ${n(sizePt)} re f`,
    'Q',
    'q',
    `${n(mmToPt(0.25))} w`,
    '0.06 0.10 0.20 RG',
    `${n(xPt + insetPt)} ${n(yPt + insetPt)} ${n(sizePt - insetPt * 2)} ${n(sizePt - insetPt * 2)} re S`,
    `${n(centerXPt - crosshalfPt)} ${n(centerYPt)} m ${n(centerXPt + crosshalfPt)} ${n(centerYPt)} l`,
    `${n(centerXPt)} ${n(centerYPt - crosshalfPt)} m ${n(centerXPt)} ${n(centerYPt + crosshalfPt)} l`,
    'S',
    'Q',
    drawImage('LbT', titleMatrix),
    drawImage('LbH', hintMatrix),
    `% ${CALIBRATION_SQUARE_MM} mm calibration square`,
  ].join('\n');
}
