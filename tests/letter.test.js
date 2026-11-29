import test from 'node:test';
import assert from 'node:assert/strict';

import { computeLayout } from '../dist/pechat-na-a4/lib/layout.js';
import { composePdf } from '../dist/pechat-na-a4/lib/pdf-document.js';

const fakeJpeg = {
  bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
  widthPx: 1,
  heightPx: 1,
};

function letterLayout(orientation) {
  return computeLayout({
    imageWidthPx: 3000,
    imageHeightPx: 2000,
    targetWidthCm: 60,
    orientation,
    marginMm: 10,
    overlapMm: 10,
    calibration: false,
    paper: 'letter',
  });
}

function pdfText(layout) {
  const bytes = composePdf({
    layout,
    imageJpeg: fakeJpeg,
    labels: layout.tiles.map(() => fakeJpeg),
    title: 'Print on US Letter',
  });
  return Buffer.from(bytes).toString('latin1');
}

test('US Letter portrait has a 612 × 792 pt MediaBox', () => {
  const layout = letterLayout('portrait');
  const text = pdfText(layout);

  assert.equal(layout.paper, 'letter');
  assert.equal(layout.page.paper, 'letter');
  assert.equal(layout.page.widthMm, 215.9);
  assert.equal(layout.page.heightMm, 279.4);
  assert.equal(
    (text.match(/\/MediaBox \[0 0 612 792\]/g) || []).length,
    layout.sheetCount,
  );
});

test('US Letter landscape has a 792 × 612 pt MediaBox', () => {
  const layout = letterLayout('landscape');
  const text = pdfText(layout);

  assert.equal(layout.page.widthMm, 279.4);
  assert.equal(layout.page.heightMm, 215.9);
  assert.equal(
    (text.match(/\/MediaBox \[0 0 792 612\]/g) || []).length,
    layout.sheetCount,
  );
});

test('sheet count follows the selected paper', () => {
  const base = {
    imageWidthPx: 2000,
    imageHeightPx: 2700,
    targetWidthCm: 20,
    orientation: 'portrait',
    marginMm: 10,
    overlapMm: 0,
  };
  const a4 = computeLayout({ ...base, paper: 'a4' });
  const letter = computeLayout({ ...base, paper: 'letter' });

  assert.equal(a4.rows, 1);
  assert.equal(letter.rows, 2);
  assert.ok(letter.sheetCount > a4.sheetCount);
});
