import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { wordPlacement } from '../dist/shared/searchable-pdf.js';
import { fitPhotoRect, mmToPt } from '../dist/shared/photo-pdf.js';
test('OCR word coordinates share the image transform and flip PDF Y exactly once', () => {
  for (const [width, height, paperWidth, paperHeight] of [[700, 800, 210, 297], [800, 700, 297, 210]]) {
    const rect = fitPhotoRect({ imageWidthPx: width, imageHeightPx: height, pageWidthMm: paperWidth, pageHeightMm: paperHeight });
    const whole = wordPlacement({ x0: 0, y0: 0, x1: width, y1: height }, width, height, rect, paperHeight);
    assert.ok(Math.abs(whole.x - mmToPt(rect.xMm)) < 1e-10);
    assert.ok(Math.abs(whole.top - whole.height - mmToPt(paperHeight - rect.yMm - rect.heightMm)) < 1e-10);
    assert.ok(Math.abs(whole.width - mmToPt(rect.widthMm)) < 1e-10);
    const quarter = wordPlacement({ x0: width / 4, y0: height / 4, x1: width / 2, y1: height / 2 }, width, height, rect, paperHeight);
    assert.ok(Math.abs(quarter.x - whole.x - whole.width / 4) < 1e-10);
    assert.ok(Math.abs(whole.top - quarter.top - whole.height / 4) < 1e-10);
  }
  for (const box of [{ x0: -1, y0: 0, x1: 100, y1: 100 }, { x0: 0, y0: 0, x1: 0, y1: 1 }, { x0: 0, y0: 0, x1: 701, y1: 10 }]) assert.throws(() => wordPlacement(box, 700, 800, {}, 297), /ocr-box/);
});
test('searchable PDF dependencies have pinned versions, font revision and matching bytes', () => {
  const root = 'dist/shared/vendor/searchable-pdf/';
  const manifest = JSON.parse(fs.readFileSync(root + 'manifest.json', 'utf8'));
  assert.equal(manifest.fontkitVersion, '1.1.1'); assert.equal(manifest.sameOriginOnly, true);
  assert.equal(manifest.fontRevision, 'ffebf8c1ee449e544955a7e813c54f9b73848eac');
  for (const entry of manifest.files) { const bytes = fs.readFileSync(root + entry.path); assert.equal(bytes.length, entry.bytes, entry.path); assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), entry.sha256, entry.path); }
  assert.equal(manifest.files.find(({ path }) => path === 'NotoSans-Regular.ttf').license, 'OFL-1.1');
});
