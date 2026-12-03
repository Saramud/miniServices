import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { expandPageSelection, pdfImageName } from '../dist/shared/pdf-to-image.js';
import { PdfToolError } from '../dist/shared/pdf-tools.js';

test('page selection expands ranges in order and rejects overlaps', () => {
  assert.deepEqual(expandPageSelection('1-3, 5', 8), [1, 2, 3, 5]);
  assert.deepEqual(expandPageSelection('', 4, { all: true }), [1, 2, 3, 4]);
  assert.throws(
    () => expandPageSelection('1-3, 2-4', 8),
    (error) => error instanceof PdfToolError && error.code === 'range-overlap',
  );
  assert.throws(
    () => expandPageSelection('1-9', 8),
    (error) => error.code === 'range-bounds',
  );
});

test('image names are safe, localized-neutral and carry the page number', () => {
  assert.equal(pdfImageName('Мои документы.pdf', 3, 'jpeg', 10), 'Мои-документы-03.jpg');
  assert.equal(pdfImageName('../../scan.pdf', 12, 'png', 12), 'scan-12.png');
  assert.equal(pdfImageName('..', 1, 'jpeg', 1), 'document-01.jpg');
});

test('PDF to image pages exist in both languages with the expected controls', () => {
  for (const [route, lang, action] of [
    ['/pdf-v-jpg/', 'ru', 'Перевести страницы'],
    ['/en/pdf-to-jpg/', 'en', 'Convert pages'],
  ]) {
    const file = `dist/${route.replace(/^\/|\/$/g, '')}/index.html`;
    const html = fs.readFileSync(file, 'utf8');
    assert.match(html, new RegExp(`<html lang="${lang}"`), route);
    assert.ok(html.includes('id="fileInput"'), route);
    assert.ok(html.includes('id="renderBtn"'), route);
    assert.ok(html.includes('name="imageFormat"'), route);
    assert.ok(html.includes('name="pageMode"'), route);
    assert.ok(html.includes(action), route);
    assert.match(html, /shared\/nav\.js/, route);
  }
});
