import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeLayout,
  mmToPt,
  pdfPlacement,
} from '../dist/pechat-na-a4/lib/layout.js';
import { composePdf } from '../dist/pechat-na-a4/lib/pdf-document.js';

const fakeJpeg = {
  bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
  widthPx: 1,
  heightPx: 1,
};

test('приёмка 1: 3:2 при ширине 60 см — 60 × 40 см и 8 листов 4 × 2', () => {
  const layout = computeLayout({
    imageWidthPx: 3000,
    imageHeightPx: 2000,
    targetWidthCm: 60,
    orientation: 'portrait',
    marginMm: 10,
    overlapMm: 10,
    calibration: false,
  });

  assert.equal(layout.image.widthCm, 60);
  assert.equal(layout.image.heightCm, 40);
  assert.equal(layout.cols, 4);
  assert.equal(layout.rows, 2);
  assert.equal(layout.sheetCount, 8);
  assert.equal(layout.pageCount, 8);
  assert.deepEqual(
    layout.tiles.map((tile) => [tile.row, tile.col, tile.index]),
    [
      [1, 1, 1],
      [1, 2, 2],
      [1, 3, 3],
      [1, 4, 4],
      [2, 1, 5],
      [2, 2, 6],
      [2, 3, 7],
      [2, 4, 8],
    ],
  );
});

test('приёмка 1: контрольный лист первым даёт 9 страниц PDF', () => {
  const layout = computeLayout({
    imageWidthPx: 3000,
    imageHeightPx: 2000,
    targetWidthCm: 60,
    orientation: 'portrait',
    marginMm: 10,
    overlapMm: 10,
    calibration: true,
  });

  assert.equal(layout.sheetCount, 8);
  assert.equal(layout.pageCount, 9);

  const bytes = composePdf({
    layout,
    imageJpeg: { ...fakeJpeg, widthPx: 3000, heightPx: 2000 },
    labels: layout.tiles.map(() => fakeJpeg),
    calibrationLabels: {
      title: fakeJpeg,
      hint: fakeJpeg,
    },
  });
  const text = Buffer.from(bytes).toString('latin1');

  assert.match(text, /\/Count 9/);
  assert.equal((text.match(/\/Type \/Page /g) || []).length, 9);
  // 600 × 400 mm in PDF points, placed at 1:1.
  assert.match(text, /1700\.787 0 0 1133\.858/);
});

test('приёмка 2: ровно 19 см при нулевом нахлёсте — один книжный лист', () => {
  const layout = computeLayout({
    imageWidthPx: 1900,
    imageHeightPx: 2770,
    targetWidthCm: 19,
    orientation: 'portrait',
    marginMm: 10,
    overlapMm: 0,
    calibration: false,
  });

  assert.equal(layout.cols, 1);
  assert.equal(layout.rows, 1);
  assert.equal(layout.sheetCount, 1);
  assert.equal(layout.pageCount, 1);
  assert.equal(layout.tiles[0].widthMm, 190);
  assert.equal(layout.tiles[0].heightMm, 277);
  assert.equal(layout.page.widthMm, 210);
  assert.equal(layout.page.heightMm, 297);
});

test('приёмка 2: альбомная ориентация меняет стороны A4 местами', () => {
  const portrait = computeLayout({
    imageWidthPx: 1900,
    imageHeightPx: 2770,
    targetWidthCm: 19,
    orientation: 'portrait',
    marginMm: 10,
    overlapMm: 0,
  });
  const landscape = computeLayout({
    imageWidthPx: 1900,
    imageHeightPx: 2770,
    targetWidthCm: 19,
    orientation: 'landscape',
    marginMm: 10,
    overlapMm: 0,
  });

  assert.equal(landscape.page.widthMm, portrait.page.heightMm);
  assert.equal(landscape.page.heightMm, portrait.page.widthMm);
  assert.equal(landscape.page.widthMm, 297);
  assert.equal(landscape.page.heightMm, 210);
  assert.equal(landscape.content.widthMm, portrait.content.heightMm);
  assert.equal(landscape.content.heightMm, portrait.content.widthMm);
});

test('приёмка 3: соседние листы повторяют полосу нахлёста без смены масштаба', () => {
  const layout = computeLayout({
    imageWidthPx: 4000,
    imageHeightPx: 3000,
    targetWidthCm: 40,
    orientation: 'portrait',
    marginMm: 10,
    overlapMm: 10,
  });
  const first = layout.tiles[0];
  const second = layout.tiles[1];
  const firstPlacement = pdfPlacement(layout, first);
  const secondPlacement = pdfPlacement(layout, second);

  assert.equal(firstPlacement.image.a, secondPlacement.image.a);
  assert.equal(firstPlacement.image.d, secondPlacement.image.d);

  const overlapStartMm = second.x0Mm;
  const firstPageX = firstPlacement.image.e + mmToPt(overlapStartMm);
  const secondPageX = secondPlacement.image.e + mmToPt(overlapStartMm);

  assert.ok(Math.abs(firstPageX - mmToPt(layout.marginMm + overlapStartMm)) < 1e-9);
  assert.ok(Math.abs(secondPageX - mmToPt(layout.marginMm)) < 1e-9);
  assert.ok(
    Math.abs(firstPlacement.image.e - secondPlacement.image.e - mmToPt(layout.stepX)) <
      1e-9,
  );
  assert.ok(
    Math.abs(first.x0Mm + first.widthMm - second.x0Mm - layout.overlapMm) < 1e-9,
  );
});

test('приёмка 3: в PDF соседние листы имеют тот же масштаб и сдвиг на шаг', () => {
  const layout = computeLayout({
    imageWidthPx: 4000,
    imageHeightPx: 3000,
    targetWidthCm: 40,
    orientation: 'portrait',
    marginMm: 10,
    overlapMm: 10,
  });
  const fakeJpeg = {
    bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    widthPx: 4000,
    heightPx: 3000,
  };
  const bytes = composePdf({
    layout,
    imageJpeg: fakeJpeg,
    labels: layout.tiles.map(() => fakeJpeg),
  });
  const text = Buffer.from(bytes).toString('latin1');
  const draws = [...text.matchAll(
    /([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) cm\s*\/Im Do/g,
  )].map((match) => match.slice(1).map(Number));

  assert.equal(draws.length, layout.sheetCount);
  // Column 2 repeats the same image at the same scale, shifted by stepX.
  assert.equal(draws[0][0], draws[1][0]);
  assert.equal(draws[0][3], draws[1][3]);
  assert.ok(Math.abs(draws[1][4] - draws[0][4] + mmToPt(layout.stepX)) < 0.01);
  // The second row repeats the same scale and shifts by stepY.
  assert.equal(draws[0][0], draws[3][0]);
  assert.equal(draws[0][3], draws[3][3]);
  assert.ok(Math.abs(draws[3][5] - draws[0][5] - mmToPt(layout.stepY)) < 0.01);
});
