import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  classifyFileHeader,
  compatibleTools,
} from '../dist/shared/file-router.js';

function ascii(text) {
  return Array.from(text, (char) => char.charCodeAt(0));
}

test('file header classification recognises the main tool formats', () => {
  assert.equal(classifyFileHeader(new Uint8Array(ascii('%PDF-1.7'))), 'pdf');
  assert.equal(
    classifyFileHeader(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    'image',
  );
  assert.equal(classifyFileHeader(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), 'image');
  assert.equal(
    classifyFileHeader(new Uint8Array([...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBPVP8 ')])),
    'image',
  );
  assert.equal(
    classifyFileHeader(new Uint8Array([...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WAVEfmt ')])),
    'audio',
  );
  assert.equal(
    classifyFileHeader(new Uint8Array([...ascii('GIF89a')])),
    'gif',
  );
  assert.equal(
    classifyFileHeader(new Uint8Array([...ascii('\0\0\0\x18ftypisom'), 0, 0, 0, 0])),
    'video',
  );
  assert.equal(
    classifyFileHeader(new Uint8Array([...ascii('\0\0\0\x18ftypM4A '), 0, 0, 0, 0])),
    'audio',
  );
  assert.equal(classifyFileHeader(new Uint8Array(), { name: 'captions.srt' }), 'text');
  assert.equal(classifyFileHeader(new Uint8Array(), { name: 'photo.heic' }), 'heif');
  assert.equal(classifyFileHeader(new Uint8Array(), { type: 'image/png' }), 'image');
  assert.equal(classifyFileHeader(new Uint8Array(), { name: 'archive.zip' }), '');
});

test('HEIC fixture is detected by signature for file-first routing', () => {
  const bytes = fs.readFileSync('tests/fixtures/media/landscape.heic');
  assert.equal(classifyFileHeader(new Uint8Array(bytes.subarray(0, 256))), 'heif');
});

test('compatible tools come from the registry in a useful order with site paths', () => {
  const ruHeif = compatibleTools('heif', { lang: 'ru', basePath: '/' });
  assert.deepEqual(
    ruHeif.map((tool) => tool.id),
    ['heic-to-jpg', 'photos-to-pdf', 'image-converter'],
  );
  assert.equal(ruHeif[0].href, '/heic-v-jpg/');

  const enImages = compatibleTools('image', { lang: 'en', basePath: '/miniServices/' });
  assert.equal(enImages[0].id, 'compress');
  assert.equal(enImages[0].href, '/miniServices/en/batch-image-compressor/');
  assert.ok(enImages.some((tool) => tool.id === 'photos-to-pdf'));
  assert.ok(enImages.every((tool) => tool.title && tool.href.startsWith('/miniServices/en/')));

  assert.ok(compatibleTools('pdf', { lang: 'ru' }).some((tool) => tool.id === 'compress-pdf'));
  assert.ok(compatibleTools('video', { lang: 'en' }).some((tool) => tool.id === 'video-to-mp3'));
  assert.ok(compatibleTools('audio', { lang: 'ru' }).some((tool) => tool.id === 'audio-to-text'));
  assert.deepEqual(compatibleTools('text', { lang: 'en' }).map((tool) => tool.id), [
    'translate-subtitles',
    'subtitles',
  ]);
  assert.deepEqual(compatibleTools('gif', { lang: 'ru' }), []);
  assert.deepEqual(compatibleTools('', { lang: 'ru' }), []);
});
