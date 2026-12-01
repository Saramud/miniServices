import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_ARTWORK_SHEETS,
  calibrationGeometry,
  computeLayout,
  cropMarksMm,
  mmToPt,
  pdfPlacement,
  validateSettings,
} from '../dist/pechat-na-a4/lib/layout.js';

const base = {
  imageWidthPx: 4000,
  imageHeightPx: 3000,
  targetWidthCm: 40,
  orientation: 'portrait',
  marginMm: 10,
  overlapMm: 10,
  calibration: false,
};

test('40 × 30 см на A4: 3 × 2 листа и правильные обрезки', () => {
  const layout = computeLayout(base);

  assert.equal(layout.cols, 3);
  assert.equal(layout.rows, 2);
  assert.equal(layout.sheetCount, 6);
  assert.equal(layout.pageCount, 6);
  assert.equal(layout.tiles.length, 6);

  assert.deepEqual(
    layout.tiles.map((tile) => [tile.row, tile.col, tile.index]),
    [
      [1, 1, 1],
      [1, 2, 2],
      [1, 3, 3],
      [2, 1, 4],
      [2, 2, 5],
      [2, 3, 6],
    ],
  );

  assert.deepEqual(
    layout.tiles.map((tile) => [
      Math.round(tile.widthMm * 100) / 100,
      Math.round(tile.heightMm * 100) / 100,
    ]),
    [
      [190, 277],
      [190, 277],
      [40, 277],
      [190, 33],
      [190, 33],
      [40, 33],
    ],
  );
});

test('физическая ширина и пропорции сохраняются без искажения', () => {
  const layout = computeLayout(base);

  assert.equal(layout.image.widthMm, 400);
  assert.equal(layout.image.heightMm, 300);
  assert.equal(layout.image.widthCm, 40);
  assert.equal(layout.image.heightCm, 30);

  const placement = pdfPlacement(layout, layout.tiles[4]);
  assert.ok(Math.abs(placement.image.a - mmToPt(400)) < 1e-9);
  assert.ok(Math.abs(placement.image.d - mmToPt(300)) < 1e-9);
  assert.ok(
    Math.abs(placement.image.a / placement.image.d - 400 / 300) < 1e-9,
    'матрица не должна растягивать изображение',
  );
  assert.equal(placement.image.b, 0);
  assert.equal(placement.image.c, 0);
});

test('нахлёст дублируется на соседних листах', () => {
  const layout = computeLayout(base);
  const first = layout.tiles[0];
  const second = layout.tiles[1];

  assert.equal(second.x0Mm, 190 - 10);
  assert.equal(first.widthMm, 190);
  assert.ok(
    Math.abs(first.x0Mm + first.widthMm - second.x0Mm - 10) < 1e-9,
    'первый и второй лист должны пересекаться ровно на 10 мм',
  );

  const lower = layout.tiles[3];
  assert.equal(lower.y0Mm, 277 - 10);
  assert.equal(first.heightMm, 277);
  assert.ok(
    Math.abs(first.y0Mm + first.heightMm - lower.y0Mm - 10) < 1e-9,
  );
});

test('PDF-рамка второго ряда совпадает с нижней частью изображения', () => {
  const layout = computeLayout(base);
  const tile = layout.tiles[3]; // row 2, col 1
  const placement = pdfPlacement(layout, tile);

  assert.equal(tile.widthMm, 190);
  assert.equal(tile.heightMm, 33);
  assert.ok(Math.abs(placement.clip.yPt - mmToPt(254)) < 1e-9);
  assert.ok(Math.abs(placement.clip.heightPt - mmToPt(33)) < 1e-9);
  assert.ok(Math.abs(placement.image.f - mmToPt(254)) < 1e-9);
});

test('альбомная ориентация меняет MediaBox и раскладку', () => {
  const layout = computeLayout({ ...base, orientation: 'landscape' });

  assert.equal(layout.page.widthMm, 297);
  assert.equal(layout.page.heightMm, 210);
  assert.equal(layout.cols, 2);
  assert.equal(layout.rows, 2);
  assert.equal(layout.sheetCount, 4);
  assert.deepEqual(
    layout.tiles.map((tile) => [tile.widthMm, tile.heightMm]),
    [
      [277, 190],
      [133, 190],
      [277, 120],
      [133, 120],
    ],
  );
});

test('калибровочная страница добавляется и не пересекает artwork', () => {
  const layout = computeLayout({ ...base, calibration: true });
  const geometry = calibrationGeometry(layout);

  assert.equal(layout.sheetCount, 6);
  assert.equal(layout.pageCount, 7);
  assert.equal(geometry.square.widthMm, 50);
  assert.equal(geometry.square.heightMm, 50);

  const squareRight = geometry.square.xMm + geometry.square.widthMm;
  const squareBottom = geometry.square.yMm + geometry.square.heightMm;
  assert.ok(geometry.square.xMm > 0);
  assert.ok(geometry.square.yMm > layout.marginMm);
  assert.ok(squareRight < layout.page.widthMm);
  assert.ok(squareBottom < layout.page.heightMm);
  assert.ok(geometry.hint.yMm >= squareBottom);
  assert.ok(
    geometry.hint.yMm + geometry.hint.heightMm < layout.page.heightMm,
  );
});

test('метки обрезки снаружи изображения и внутри страницы', () => {
  for (const marginMm of [5, 10, 20]) {
    const layout = computeLayout({ ...base, marginMm });

    for (const tile of layout.tiles) {
      const marks = cropMarksMm(layout, tile);
      assert.equal(marks.length, 8);

      for (const mark of marks) {
        for (const [x, y] of [
          [mark.x1Mm, mark.y1Mm],
          [mark.x2Mm, mark.y2Mm],
        ]) {
          assert.ok(x >= 0 && x <= layout.page.widthMm, 'метка вышла за ширину');
          assert.ok(y >= 0 && y <= layout.page.heightMm, 'метка вышла за высоту');

          const insideImage =
            x > layout.marginMm &&
            x < layout.marginMm + tile.widthMm &&
            y > layout.marginMm &&
            y < layout.marginMm + tile.heightMm;
          assert.equal(insideImage, false, 'метка не должна попадать на картинку');
        }
      }
    }
  }
});

test('валидация объясняет неверные файлы и настройки', () => {
  const tooMany = validateSettings({
    ...base,
    imageHeightPx: 100000,
    targetWidthCm: 500,
  });
  assert.ok(
    tooMany.some((error) => error.message.includes(String(MAX_ARTWORK_SHEETS))),
  );

  assert.ok(
    validateSettings({ ...base, marginMm: 4 }).some(
      (error) => error.field === 'marginMm',
    ),
  );
  assert.ok(
    validateSettings({ ...base, marginMm: 21 }).some(
      (error) => error.field === 'marginMm',
    ),
  );
  assert.ok(
    validateSettings({ ...base, overlapMm: 190 }).some(
      (error) => error.field === 'overlapMm',
    ),
  );
  assert.ok(
    validateSettings({ ...base, overlapMm: 21 }).some(
      (error) => error.field === 'overlapMm',
    ),
  );
  assert.ok(
    validateSettings({ ...base, targetWidthCm: 4 }).some(
      (error) => error.field === 'widthCm',
    ),
  );
  assert.ok(
    validateSettings({ ...base, targetWidthCm: 301 }).some(
      (error) => error.field === 'widthCm',
    ),
  );
  assert.deepEqual(validateSettings({ ...base, marginMm: 5 }), []);
  assert.deepEqual(validateSettings({ ...base, marginMm: 20 }), []);
  assert.deepEqual(validateSettings({ ...base, overlapMm: 0 }), []);
  assert.deepEqual(validateSettings({ ...base, overlapMm: 20 }), []);
  assert.deepEqual(validateSettings({ ...base, targetWidthCm: 5 }), []);
  assert.deepEqual(
    validateSettings({
      ...base,
      imageHeightPx: 100,
      targetWidthCm: 300,
    }),
    [],
  );
  assert.ok(
    validateSettings({ ...base, imageWidthPx: 0 }).some(
      (error) => error.field === 'image',
    ),
  );
  assert.deepEqual(validateSettings(base), []);
});

test('слишком большой запрос не строит тысячи плиток', () => {
  const layout = computeLayout({
    ...base,
    imageHeightPx: 100000,
    targetWidthCm: 500,
  });

  assert.equal(layout.tooManySheets, true);
  assert.equal(layout.tiles.length, 0);
  assert.ok(layout.sheetCount > MAX_ARTWORK_SHEETS);
});

test('automatic orientation minimizes the sheet count and prefers portrait for ties', () => {
  for (const paper of ['a4', 'a3', 'letter']) {
    for (const targetWidthCm of [5, 25, 40, 80, 300]) {
      const input = { ...base, paper, targetWidthCm };
      const portrait = computeLayout(input);
      const landscape = computeLayout({ ...input, orientation: 'landscape' });
      const auto = { ...input, orientation: 'auto' };
      const expected = landscape.sheetCount < portrait.sheetCount ? landscape : portrait;
      assert.deepEqual(computeLayout(auto), expected);
      assert.deepEqual(validateSettings(auto), validateSettings({ ...auto, orientation: expected.page.orientation }));
    }
  }
});
