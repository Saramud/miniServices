import test from 'node:test';
import assert from 'node:assert/strict';

import { MAX_CACHED_VIEWS, canEvictView } from '../dist/shared/nav-cache.js';

test('active view, pending scripts and processing tools are never evicted', () => {
  assert.equal(canEvictView({ key: '/a/', currentKey: '/a/', cachePolicy: 'ephemeral' }), false);
  assert.equal(canEvictView({ key: '/a/', currentKey: '/b/', scripts: [{}], cachePolicy: 'ephemeral' }), false);
  assert.equal(canEvictView({ key: '/a/', currentKey: '/b/', toolState: 'processing', cachePolicy: 'ephemeral' }), false);
  assert.equal(canEvictView({
    key: '/a/',
    currentKey: '/b/',
    activeJobRoute: '/a/',
    cachePolicy: 'ephemeral',
  }), false);
});

test('only explicitly stateless pages are eligible; tool results stay cached', () => {
  assert.equal(canEvictView({ key: '/a/', currentKey: '/b/' }), false);
  assert.equal(canEvictView({ key: '/a/', currentKey: '/b/', cachePolicy: 'stateful' }), false);
  assert.equal(canEvictView({ key: '/a/', currentKey: '/b/', cachePolicy: 'ephemeral' }), true);
  assert.equal(canEvictView({
    key: '/miniServices/en/batch-image-compressor/',
    currentKey: '/miniServices/en/',
    toolState: 'success',
  }), false);
});

test('background job route matching ignores trailing slashes', () => {
  assert.equal(canEvictView({
    key: '/miniServices/video-v-srt/',
    currentKey: '/miniServices/',
    activeJobRoute: '/miniServices/video-v-srt',
    cachePolicy: 'ephemeral',
  }), false);
  assert.equal(MAX_CACHED_VIEWS, 8);
});
