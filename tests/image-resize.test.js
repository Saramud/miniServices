import test from 'node:test';
import assert from 'node:assert/strict';

import { computeResizeSize, ImageToolError } from '../dist/shared/image-tools.js';

test('long-side resize keeps proportions and never upscales by default', () => {
  assert.deepEqual(
    computeResizeSize(4000, 3000, { mode: 'long-side', longSide: 1920 }),
    { width: 1920, height: 1440, changed: true },
  );
  assert.deepEqual(
    computeResizeSize(1200, 800, { mode: 'long-side', longSide: 1920 }),
    { width: 1200, height: 800, changed: false },
  );
  assert.deepEqual(
    computeResizeSize(1200, 800, { mode: 'long-side', longSide: 1920, allowUpscale: true }),
    { width: 1920, height: 1280, changed: true },
  );
});

test('width resize uses the long edge and keeps the aspect ratio', () => {
  assert.deepEqual(
    computeResizeSize(4000, 3000, { mode: 'width', width: 800 }),
    { width: 800, height: 600, changed: true },
  );
  assert.deepEqual(
    computeResizeSize(800, 600, { mode: 'width', width: 800 }),
    { width: 800, height: 600, changed: false },
  );
});

test('exact resize respects the aspect lock and the no-upscale rule', () => {
  assert.deepEqual(
    computeResizeSize(4000, 3000, { mode: 'exact', width: 800, height: 800 }),
    { width: 800, height: 600, changed: true },
  );
  assert.deepEqual(
    computeResizeSize(4000, 3000, {
      mode: 'exact', width: 800, height: 1000, lockAspect: false,
    }),
    { width: 800, height: 1000, changed: true },
  );
  assert.deepEqual(
    computeResizeSize(800, 600, {
      mode: 'exact', width: 2000, height: 1500, lockAspect: false,
    }),
    { width: 800, height: 600, changed: false },
  );
  assert.deepEqual(
    computeResizeSize(800, 600, {
      mode: 'exact', width: 2000, height: 300, lockAspect: false,
      allowUpscale: true,
    }),
    { width: 2000, height: 300, changed: true },
  );
});

test('invalid resize values fail with a setting error', () => {
  for (const options of [
    { mode: 'long-side', longSide: 0 },
    { mode: 'width', width: -1 },
    { mode: 'exact', width: 0, height: 0 },
  ]) {
    assert.throws(
      () => computeResizeSize(1000, 800, options),
      (error) => error instanceof ImageToolError && error.code === 'size',
      JSON.stringify(options),
    );
  }
  assert.throws(
    () => computeResizeSize(1000, 800, { mode: 'unknown' }),
    (error) => error instanceof ImageToolError && error.code === 'mode',
  );
});
