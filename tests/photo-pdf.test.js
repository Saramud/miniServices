import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildPhotoPdf,
  fitPhotoRect,
  pageOrientationFor,
  pageSizeMm,
  photoPagePlan,
} from '../dist/shared/photo-pdf.js';

function fakeJpeg(widthPx, heightPx) {
  return {
    bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]),
    widthPx,
    heightPx,
  };
}

function latin1(bytes) {
  return Buffer.from(bytes).toString('latin1');
}

test('страница A3 сохраняет размеры 297 × 420 мм в PDF', () => {
  assert.deepEqual(pageSizeMm('a3', 'portrait'), { widthMm: 297, heightMm: 420 });
  const bytes = buildPhotoPdf({ photos: [{ jpeg: fakeJpeg(800, 1200) }], paper: 'a3' });
  assert.match(latin1(bytes), /\/MediaBox \[0 0 841\.89 1190\.551\]/);
});

test('одна фотография — одна страница с ориентацией по пропорциям', () => {
  const bytes = buildPhotoPdf({
    photos: [
      { jpeg: fakeJpeg(800, 1200) },
      { jpeg: fakeJpeg(1600, 800) },
    ],
    paper: 'a4',
    marginMm: 10,
  });
  const text = latin1(bytes);

  assert.match(text, /\/Count 2/);
  assert.equal((text.match(/\/Type \/Page /g) || []).length, 2);
  const boxes = [...text.matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)].map(
    (match) => [Number(match[1]), Number(match[2])],
  );
  assert.deepEqual(boxes[0], [595.276, 841.89]);
  assert.deepEqual(boxes[1], [841.89, 595.276]);
});

test('US Letter даёт 612 × 792 pt и 792 × 612 pt', () => {
  const bytes = buildPhotoPdf({
    photos: [
      { jpeg: fakeJpeg(900, 1200) },
      { jpeg: fakeJpeg(1200, 900) },
    ],
    paper: 'letter',
    marginMm: 10,
  });
  const text = latin1(bytes);

  assert.equal((text.match(/\/MediaBox \[0 0 612 792\]/g) || []).length, 1);
  assert.equal((text.match(/\/MediaBox \[0 0 792 612\]/g) || []).length, 1);
});

test('фото вписывается целиком, по центру, с полями 10 мм', () => {
  const rect = fitPhotoRect({
    imageWidthPx: 800,
    imageHeightPx: 1200,
    pageWidthMm: 210,
    pageHeightMm: 297,
    marginMm: 10,
  });

  assert.ok(rect.widthMm <= 190 + 1e-9);
  assert.ok(rect.heightMm <= 277 + 1e-9);
  assert.ok(Math.abs(rect.widthMm / rect.heightMm - 800 / 1200) < 1e-9);
  assert.ok(rect.xMm >= 10 - 1e-9);
  assert.ok(rect.yMm >= 10 - 1e-9);
  assert.ok(rect.xMm + rect.widthMm <= 200 + 1e-9);
  assert.ok(rect.yMm + rect.heightMm <= 287 + 1e-9);
  assert.ok(Math.abs(rect.xMm - (210 - rect.widthMm) / 2) < 1e-9);
  assert.ok(Math.abs(rect.yMm - (297 - rect.heightMm) / 2) < 1e-9);
});

test('план страниц сохраняет порядок и поворот страницы', () => {
  const plan = photoPagePlan(
    [
      { widthPx: 1200, heightPx: 800 },
      { widthPx: 800, heightPx: 1200 },
      { widthPx: 1000, heightPx: 1000 },
    ],
    'letter',
    10,
  );

  assert.deepEqual(
    plan.map((page) => page.index),
    [1, 2, 3],
  );
  assert.deepEqual(
    plan.map((page) => page.orientation),
    ['landscape', 'portrait', 'landscape'],
  );
  assert.deepEqual(pageSizeMm('a4', 'portrait'), {
    widthMm: 210,
    heightMm: 297,
  });
  assert.equal(pageOrientationFor(1000, 1000), 'landscape');
});

test('пустой список фотографий не создаёт PDF', () => {
  assert.throws(() => buildPhotoPdf({ photos: [] }), /no photos/i);
});
