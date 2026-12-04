import test from 'node:test';
import assert from 'node:assert/strict';

import { MAX_CACHED_VIEWS, canEvictView } from '../dist/shared/nav-cache.js';

test('active view, pending scripts and processing tools are never evicted', () => {
  assert.equal(canEvictView({ key: '/a/', currentKey: '/a/' }), false);
  assert.equal(canEvictView({ key: '/a/', currentKey: '/b/', scripts: [{}] }), false);
  assert.equal(canEvictView({ key: '/a/', currentKey: '/b/', toolState: 'processing' }), false);
  assert.equal(canEvictView({
    key: '/a/',
    currentKey: '/b/',
    activeJobRoute: '/a/',
  }), false);
  assert.equal(canEvictView({ key: '/a/', currentKey: '/b/' }), true);
});

test('background job route matching ignores trailing slashes', () => {
  assert.equal(canEvictView({
    key: '/miniServices/video-v-srt/',
    currentKey: '/miniServices/',
    activeJobRoute: '/miniServices/video-v-srt',
  }), false);
  assert.equal(MAX_CACHED_VIEWS, 8);
});
