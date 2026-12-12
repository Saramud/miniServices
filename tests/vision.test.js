import test from 'node:test';
import assert from 'node:assert/strict';
import { idPhotoSize, idSheetLayout, buildIdSheet } from '../dist/shared/id-photo.js';
import { textErrorRate } from '../dist/shared/ocr.js';
import { handoffTargets } from '../dist/shared/tool-registry.js';

test('ID dimensions use exact mm/DPI conversion and reject unsafe sizes', () => {
  assert.deepEqual(idPhotoSize(35, 45, 300), { width: 413, height: 531 });
  assert.deepEqual(idPhotoSize(50, 50, 600), { width: 1181, height: 1181 });
  for (const args of [[0, 45, 300], [35, 1000, 300], [35, 45, 500], [NaN, 45, 300]]) assert.throws(() => idPhotoSize(...args), /settings/);
});
test('A4 layout retains margins, spacing and calibration area', () => {
  const places = idSheetLayout(35, 45, 6);
  assert.equal(places.length, 6);
  assert.deepEqual(places[0], { x: 10, y: 10, width: 35, height: 45 });
  assert.equal(places[1].x - places[0].x, 40);
  assert.equal(places[4].y, 60);
  for (const r of places) { assert.ok(r.x + r.width <= 200); assert.ok(r.y + r.height <= 267); }
  assert.throws(() => idSheetLayout(100, 100, 6), /capacity/);
  assert.throws(() => idSheetLayout(35, 45, 1.5), /settings/);
});
test('ID PDF uses one embedded image, repeated placements and physical A4', async () => {
  const pdf = buildIdSheet(new Uint8Array([255, 216, 255, 217]), { width: 413, height: 531 }, { widthMM: 35, heightMM: 45, copies: 6 });
  const text = await pdf.text();
  assert.equal((text.match(/\/Photo Do/g) || []).length, 6);
  assert.equal((text.match(/\/Subtype \/Image/g) || []).length, 1);
  assert.match(text, /\/MediaBox \[0 0 595\.276 841\.89\]/);
  assert.match(text, /28\.346 28\.346 28\.346 28\.346 re S/);
});
test('CER/WER includes substitutions, insertions, deletions and empty text', () => {
  assert.equal(textErrorRate('текст', 'текст'), 0);
  assert.equal(textErrorRate('abcd', 'abXd'), .25);
  assert.equal(textErrorRate('one two', 'one three', true), .5);
  assert.equal(textErrorRate('', ''), 0);
  assert.equal(textErrorRate('', 'x'), 1);
  assert.equal(textErrorRate('abcd', 'abc'), .25);
});
test('ordinary OCR text is not offered to subtitle-only destinations', () => {
  assert.deepEqual(handoffTargets('image-to-text', ['plain-text']).map((tool) => tool.id), ['summarize-pdf', 'translate-pdf']);
});
