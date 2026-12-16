import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TOOL_REGISTRY } from '../dist/shared/tool-registry.js';

import {
  formatBytes,
  groupFiles,
  matchesFileInput,
  normalizeKind,
  renamedFilename,
  splitFilename,
  toolAcceptsKind,
} from '../dist/shared/files.js';

test('multi-file destinations match the actual file inputs in both languages', () => {
  for (const tool of TOOL_REGISTRY) {
    for (const route of [tool.ru, tool.en]) {
      const html = readFileSync(new URL(`../dist${route}index.html`, import.meta.url), 'utf8');
      const input = html.match(/<input\b[^>]*\bid="fileInput"[^>]*>/i)?.[0];
      assert.ok(input, route);
      assert.equal(Boolean(tool.multiple), /\bmultiple\b/i.test(input), route);
    }
  }
});

test('saved files respect picker formats even when subtitles share the TXT MIME type', () => {
  const captions = { filename: 'Film.RU.SRT', mime: 'text/plain' };
  const notes = { filename: 'Notes.txt', mime: 'text/plain;charset=utf-8' };
  const subtitles = '.srt,.vtt,text/plain';
  const documents = 'application/pdf,.pdf,text/plain,.txt';
  assert.ok(matchesFileInput(captions, subtitles));
  assert.ok(!matchesFileInput(captions, documents));
  assert.ok(!matchesFileInput(notes, subtitles));
  assert.ok(matchesFileInput(notes, documents));
  assert.ok(matchesFileInput({ filename: 'Film.mp4', mime: 'video/mp4' }, 'video/*'));
  assert.ok(!matchesFileInput({ filename: 'Clip.gif', mime: 'image/gif' }, '.png,.jpg,image/jpeg'));
});

test('renaming preserves the file format, Unicode and inner dots', () => {
  assert.deepEqual(splitFilename('draft.v1.JPG'), { base: 'draft.v1', ext: '.JPG' });
  assert.equal(renamedFilename('draft.v1.JPG', 'Фото 2.0.jpg'), 'Фото 2.0.JPG');
  assert.equal(renamedFilename('input.pdf', 'document.txt'), 'document.txt.pdf');
  assert.equal(renamedFilename('input.pdf', ' ../Проект:  1 '), 'Проект- 1.pdf');
  assert.equal(renamedFilename('notes', 'Report'), 'Report');
  for (const invalid of [' ', '...', '.pdf', 'NUL', 'com1', 'я'.repeat(126)]) {
    assert.equal(renamedFilename('input.pdf', invalid), '');
  }
});

test('text and plain-text result kinds share one family', () => {
  assert.equal(normalizeKind('plain-text', 'text/plain'), 'text');
  assert.equal(normalizeKind('text', 'text/plain'), 'text');
  assert.equal(normalizeKind('', 'application/x-subrip'), 'text');
  assert.equal(normalizeKind('', 'image/gif'), 'gif');
  assert.equal(toolAcceptsKind({ accepts: ['pdf', 'plain-text'] }, 'text'), true);
  assert.equal(toolAcceptsKind({ accepts: ['text'] }, 'plain-text'), true);
  assert.equal(toolAcceptsKind({ accepts: ['image'] }, 'pdf'), false);
});

test('files are grouped by batch and keep their original order', () => {
  const groups = groupFiles([
    { id: 'b', batchId: 'one', order: 1, size: 20, createdAt: 20 },
    { id: 'a', batchId: 'one', order: 0, size: 10, createdAt: 20 },
    { id: 'c', batchId: 'two', order: 0, size: 30, createdAt: 30 },
  ]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].batchId, 'two');
  assert.equal(groups[0].totalSize, 30);
  assert.deepEqual(groups[1].items.map((item) => item.id), ['a', 'b']);
  assert.equal(groups[1].totalSize, 30);
});

test('sizes stay compact and readable', () => {
  assert.equal(formatBytes(0, 'ru'), '0 Б');
  assert.equal(formatBytes(1024, 'ru'), '1 КБ');
  assert.equal(formatBytes(1536, 'en'), '1.5 KB');
  assert.equal(formatBytes(120 * 1024 * 1024, 'ru'), '120 МБ');
});
