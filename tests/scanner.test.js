import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCorners, squareToQuad, projectPoint, scanOutputSize, rotateCorners, fullPageCorners, rectifyPixels } from '../dist/shared/scanner-geometry.js';

test('projective mapping retains all four corners and has correct interior', () => {
  const points = [{ x: .2, y: .1 }, { x: .8, y: .2 }, { x: .9, y: .9 }, { x: .1, y: .8 }], matrix = squareToQuad(points);
  [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([x, y], i) => { const p = projectPoint(matrix, x, y); assert.ok(Math.abs(p.x - points[i].x) < 1e-10); assert.ok(Math.abs(p.y - points[i].y) < 1e-10); });
  const p = projectPoint(matrix, .5, .5); assert.ok(p.x > .4 && p.x < .6 && p.y > .3 && p.y < .6);
});
test('scanner rejects crossed, repeated, reversed, tiny and outside corners', () => {
  const full = fullPageCorners();
  for (const invalid of [[full[0], full[2], full[1], full[3]], [full[0], full[0], full[2], full[3]], [...full].reverse(), full.map(({ x, y }) => ({ x: x * .01, y: y * .01 })), [{ x: -.1, y: 0 }, ...full.slice(1)]]) assert.throws(() => validateCorners(invalid), /corners/);
});
test('rotation is reversible; output pixel budget is conservative', () => {
  let points = [{ x: .1, y: .1 }, { x: .8, y: .1 }, { x: .9, y: .8 }, { x: .1, y: .9 }]; const original = JSON.stringify(points);
  for (let i = 0; i < 4; i++) points = rotateCorners(points);
  JSON.parse(original).forEach((p, i) => { assert.ok(Math.abs(p.x - points[i].x) < 1e-10); assert.ok(Math.abs(p.y - points[i].y) < 1e-10); });
  const size = scanOutputSize(points, 10000, 8000); assert.ok(size.width * size.height <= 4_000_000);
});
test('rectification samples actual pixels and gray/BW modes are explicit', () => {
  const pixels = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]);
  const output = rectifyPixels(pixels, 2, 2, fullPageCorners()); assert.deepEqual(output.pixels, pixels);
  const gray = rectifyPixels(pixels, 2, 2, fullPageCorners(), { mode: 'gray' }).pixels; assert.equal(gray[0], 76); assert.equal(gray[0], gray[1]);
  const bw = rectifyPixels(pixels, 2, 2, fullPageCorners(), { mode: 'bw', threshold: 100 }).pixels; assert.equal(bw[0], 0); assert.equal(bw[4], 255);
});
