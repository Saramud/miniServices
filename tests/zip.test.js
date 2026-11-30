import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildZip,
  buildBlobZip,
  crc32,
  normalizeZipName,
  uniqueZipName,
} from '../dist/shared/zip.js';

test('ZIP из Blob совпадает с архивом из байтов, в том числе для больших записей', async () => {
  const date = new Date(2026, 10, 30);
  const entries = [
    { name: 'фото.png', date, bytes: Uint8Array.from({ length: 150_000 }, (_, index) => index % 193) },
    { name: 'фото.png', date, bytes: Uint8Array.of(2, 7) },
  ];
  const blob = await buildBlobZip(entries.map(({ name, date, bytes }) => ({ name, date, blob: new Blob([bytes]) })));
  assert.equal(blob.type, 'application/zip');
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), buildZip(entries));
});

function findEocd(bytes) {
  for (let index = bytes.length - 22; index >= 0; index -= 1) {
    if (
      bytes[index] === 0x50 &&
      bytes[index + 1] === 0x4b &&
      bytes[index + 2] === 0x05 &&
      bytes[index + 3] === 0x06
    ) {
      return index;
    }
  }
  throw new Error('EOCD not found');
}

function readEntries(bytes) {
  const eocd = findEocd(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(eocd + 10, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  const entries = [];
  let offset = centralOffset;

  for (let index = 0; index < count; index += 1) {
    assert.equal(view.getUint32(offset, true), 0x02014b50);
    const method = view.getUint16(offset + 10, true);
    const crc = view.getUint32(offset + 16, true);
    const size = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = new TextDecoder().decode(
      bytes.subarray(offset + 46, offset + 46 + nameLength),
    );
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const data = bytes.subarray(dataStart, dataStart + size);

    entries.push({ name, method, crc, size, data });
    offset += 46 + nameLength + extraLength + commentLength;
  }

  return entries;
}

test('ZIP хранит байты без искажений и читается по central directory', () => {
  const first = new TextEncoder().encode('первый файл');
  const second = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const bytes = buildZip([
    { name: 'photo.jpg', bytes: first },
    { name: 'image.png', bytes: second },
  ]);

  const entries = readEntries(bytes);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries.map((entry) => entry.name), [
    'photo.jpg',
    'image.png',
  ]);
  assert.equal(entries[0].method, 0);
  assert.equal(entries[0].crc, crc32(first));
  assert.equal(Buffer.from(entries[0].data).toString('utf8'), 'первый файл');
  assert.deepEqual([...entries[1].data], [0xff, 0xd8, 0xff, 0xd9]);
});

test('одинаковые имена становятся разными, каталоги внутри архива запрещены', () => {
  const bytes = buildZip([
    { name: '../photo.jpg', bytes: new Uint8Array([1]) },
    { name: 'photo.jpg', bytes: new Uint8Array([2]) },
    { name: 'dir\\photo.jpg', bytes: new Uint8Array([3]) },
  ]);

  const entries = readEntries(bytes);
  assert.deepEqual(entries.map((entry) => entry.name), [
    'photo.jpg',
    'photo-2.jpg',
    'dir-photo.jpg',
  ]);
  for (const entry of entries) {
    assert.equal(entry.name.includes('/'), false);
    assert.equal(entry.name.includes('\\'), false);
    assert.equal(entry.name.includes('..'), false);
  }
});

test('normalizeZipName и uniqueZipName не создают путей', () => {
  assert.equal(normalizeZipName('../../secret/key.png'), 'secret-key.png');
  assert.equal(normalizeZipName('  .hidden  '), 'hidden');
  assert.equal(normalizeZipName(''), 'file');

  const used = new Set();
  assert.equal(uniqueZipName('a.jpg', used), 'a.jpg');
  assert.equal(uniqueZipName('A.JPG', used), 'A-2.JPG');
  assert.equal(uniqueZipName('a.jpg', used), 'a-3.jpg');
});
