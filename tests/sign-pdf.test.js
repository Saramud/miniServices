import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  alphaBounds,
  dataUrlToBytes,
  inkAlpha,
  placementPdfRect,
  signedPdfName,
} from '../dist/shared/sign-pdf.js';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('signature data URL becomes bytes', () => {
  const bytes = dataUrlToBytes(PNG);
  assert.equal(bytes[0], 0x89);
  assert.equal(bytes[1], 0x50);
  assert.ok(bytes.length > 40);
});

test('placement maps a centered normalized box to PDF points', () => {
  const viewport = {
    width: 1000,
    height: 500,
    toPdfPoint: (x, y) => ({ x, y }),
  };
  const rect = placementPdfRect({ xRatio: 0.5, yRatio: 0.5, widthRatio: 0.2 }, viewport, 2.5);
  assert.equal(rect.width, 200);
  assert.equal(rect.height, 80);
  assert.equal(rect.x, 400);
  assert.equal(rect.y, 210);
});

test('uploaded signatures lose white paper and keep dark ink', () => {
  assert.equal(inkAlpha(255, 255, 255), 0);
  assert.equal(inkAlpha(0, 0, 0), 255);
  const edge = inkAlpha(150, 150, 150);
  assert.ok(edge > 0 && edge < 255);
});

test('alpha bounds locate the visible ink and ignore empty images', () => {
  const width = 4;
  const height = 3;
  const pixels = new Uint8ClampedArray(width * height * 4);
  pixels[(1 * width + 1) * 4 + 3] = 255;
  pixels[(1 * width + 2) * 4 + 3] = 255;
  assert.deepEqual(alphaBounds(pixels, width, height), { left: 1, top: 1, width: 2, height: 1 });
  assert.equal(alphaBounds(new Uint8ClampedArray(width * height * 4), width, height), null);
});

test('signed names stay safe and PDF-specific', () => {
  assert.equal(signedPdfName('Мои документы.pdf'), 'Мои-документы-signed.pdf');
  assert.equal(signedPdfName('../../scan'), 'scan-signed.pdf');
});

test('sign page exposes a signature pad and visual-signature warning', () => {
  for (const [route, lang, text] of [
    ['/podpisat-pdf/', 'ru', 'визуальная'],
    ['/en/sign-pdf/', 'en', 'visual'],
  ]) {
    const html = fs.readFileSync(`dist/${route.replace(/^\/|\/$/g, '')}/index.html`, 'utf8');
    assert.match(html, new RegExp(`<html lang="${lang}"`), route);
    assert.ok(html.includes('id="signPad"'), route);
    assert.ok(html.includes('id="saveBtn"'), route);
    assert.ok(html.toLowerCase().includes(text), route);
    assert.ok(html.includes('id="fileInput"'), route);
    assert.ok(html.includes('id="signColors"'), route);
    assert.match(html, /accept="[^"]*image\/webp/, route);
    const swatches = html.match(/data-color="#[0-9a-f]{6}"/gi) || [];
    assert.ok(swatches.length >= 5, `${route}: expected a colour palette`);
  }
});
