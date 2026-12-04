import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  clampCropRect,
  fitCropToAspect,
  rotateCropRect,
} from '../dist/shared/image-tools.js';

test('crop rectangles stay inside the image', () => {
  assert.deepEqual(clampCropRect({ x: -10, y: -5, width: 2000, height: 1000 }, 800, 600), {
    x: 0, y: 0, width: 800, height: 600,
  });
  assert.deepEqual(clampCropRect({ x: 700, y: 550, width: 200, height: 100 }, 800, 600), {
    x: 600, y: 500, width: 200, height: 100,
  });
});

test('aspect fitting centers a valid crop', () => {
  assert.deepEqual(fitCropToAspect({ x: 0, y: 0, width: 1000, height: 500 }, 1, 1000, 500), {
    x: 250, y: 0, width: 500, height: 500,
  });
  assert.deepEqual(fitCropToAspect({ x: 0, y: 0, width: 1000, height: 500 }, 16 / 9, 1000, 500), {
    x: 56, y: 0, width: 889, height: 500,
  });
});

test('a crop rectangle rotates with the image', () => {
  assert.deepEqual(rotateCropRect({ x: 10, y: 20, width: 100, height: 50 }, 1, 1000, 500), {
    x: 430, y: 10, width: 50, height: 100,
  });
  assert.deepEqual(rotateCropRect({ x: 10, y: 20, width: 100, height: 50 }, 2, 1000, 500), {
    x: 890, y: 430, width: 100, height: 50,
  });
  assert.deepEqual(rotateCropRect({ x: 10, y: 20, width: 100, height: 50 }, 4, 1000, 500), {
    x: 10, y: 20, width: 100, height: 50,
  });
});

test('crop pages have both exact routes and precise controls', () => {
  for (const [route, lang, action] of [
    ['/obrezat-foto/', 'ru', 'Обрезать фото'],
    ['/en/crop-image/', 'en', 'Crop photo'],
  ]) {
    const html = fs.readFileSync(`dist/${route.replace(/^\/|\/$/g, '')}/index.html`, 'utf8');
    assert.match(html, new RegExp(`<html lang="${lang}"`), route);
    for (const id of ['cropCanvas', 'cropBox', 'cropX', 'cropY', 'cropW', 'cropH', 'aspect', 'rotateLeft', 'rotateRight', 'cropBtn']) {
      assert.ok(html.includes(`id="${id}"`), `${route}: ${id}`);
    }
    assert.ok(html.includes(action), route);
    assert.match(html, /id="fileInput"/, route);
    assert.match(html, /shared\/nav\.js/, route);
  }
});
