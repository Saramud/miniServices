import test from 'node:test';
import assert from 'node:assert/strict';

import {
  jpegMetadata,
  jpegOrientation,
  metadataReport,
  pngMetadata,
  stripImageMetadata,
  stripJpegMetadata,
  stripPngMetadata,
  stripWebpMetadata,
  webpMetadata,
} from '../dist/shared/metadata.js';

function bytes(...parts) {
  const arrays = parts.map((part) => part instanceof Uint8Array ? part : new Uint8Array(part));
  const out = new Uint8Array(arrays.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of arrays) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function jpegSegment(marker, payload) {
  const length = payload.length + 2;
  return bytes([0xff, marker, length >> 8, length & 0xff], payload);
}

function textBytes(text) {
  return new Uint8Array([...text].map((character) => character.charCodeAt(0)));
}

function exifWithOrientation(value) {
  const tiff = bytes(
    textBytes('II'),
    [0x2a, 0x00],
    [8, 0, 0, 0],
    [1, 0],
    [0x12, 0x01],
    [3, 0],
    [1, 0, 0, 0],
    [value, 0, 0, 0],
    [0, 0, 0, 0],
  );
  return bytes(textBytes('Exif\0\0'), tiff);
}

function makeJpeg() {
  return bytes(
    [0xff, 0xd8],
    jpegSegment(0xe1, exifWithOrientation(6)),
    jpegSegment(0xfe, textBytes('private note')),
    jpegSegment(0xdb, [0]),
    [0xff, 0xda, 0, 2],
    [1, 2, 3, 4],
    [0xff, 0xd9],
  );
}

function pngChunk(type, data) {
  const length = data.length;
  const header = new Uint8Array([
    length >>> 24, (length >>> 16) & 0xff, (length >>> 8) & 0xff, length & 0xff,
    ...textBytes(type),
  ]);
  const crc = new Uint8Array([0, 0, 0, 0]);
  return bytes(header, data, crc);
}

function makePng() {
  return bytes(
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    pngChunk('IHDR', new Uint8Array(13)),
    pngChunk('tEXt', textBytes('GPS 55.7 37.6')),
    pngChunk('eXIf', exifWithOrientation(1)),
    pngChunk('IDAT', new Uint8Array([1, 2, 3])),
    pngChunk('IEND', new Uint8Array()),
  );
}

function webpChunk(type, data) {
  const padded = data.length + (data.length & 1);
  const out = new Uint8Array(8 + padded);
  out.set(textBytes(type), 0);
  out[4] = data.length & 0xff;
  out[5] = (data.length >>> 8) & 0xff;
  out[6] = (data.length >>> 16) & 0xff;
  out[7] = (data.length >>> 24) & 0xff;
  out.set(data, 8);
  return out;
}

function makeWebp() {
  const body = bytes(
    webpChunk('VP8X', new Uint8Array(10)),
    webpChunk('EXIF', exifWithOrientation(1)),
    webpChunk('XMP ', textBytes('<xmp/>')),
    webpChunk('VP8 ', new Uint8Array([1, 2, 3, 4])),
  );
  const header = new Uint8Array(12);
  header.set(textBytes('RIFF'), 0);
  header[4] = body.length & 0xff;
  header[5] = (body.length >>> 8) & 0xff;
  header[6] = (body.length >>> 16) & 0xff;
  header[7] = (body.length >>> 24) & 0xff;
  header.set(textBytes('WEBP'), 8);
  return bytes(header, body);
}

test('JPEG EXIF orientation is read before the tag is removed', () => {
  const jpeg = makeJpeg();
  assert.equal(jpegOrientation(jpeg), 6);
  assert.deepEqual(jpegMetadata(jpeg), ['EXIF', 'comment']);
  const stripped = stripJpegMetadata(jpeg);
  assert.deepEqual(jpegMetadata(stripped), []);
  assert.equal(jpegOrientation(stripped), 1);
  assert.equal(stripped[0], 0xff);
  assert.equal(stripped[1], 0xd8);
  assert.equal(stripped.at(-2), 0xff);
  assert.equal(stripped.at(-1), 0xd9);
  assert.ok(stripped.length < jpeg.length);
});

test('PNG text and EXIF chunks are removed while image chunks stay', () => {
  const png = makePng();
  assert.deepEqual(pngMetadata(png), ['text', 'EXIF']);
  const stripped = stripPngMetadata(png);
  assert.deepEqual(pngMetadata(stripped), []);
  const text = String.fromCharCode(...stripped);
  assert.ok(text.includes('IHDR'));
  assert.ok(text.includes('IDAT'));
  assert.ok(text.includes('IEND'));
  assert.equal(text.includes('GPS 55.7'), false);
  assert.ok(stripped.length < png.length);
});

test('WebP EXIF and XMP chunks are removed and the RIFF length is updated', () => {
  const webp = makeWebp();
  assert.deepEqual(webpMetadata(webp), ['EXIF', 'XMP']);
  const stripped = stripWebpMetadata(webp);
  assert.deepEqual(webpMetadata(stripped), []);
  const riffSize = stripped[4] | (stripped[5] << 8) | (stripped[6] << 16) | (stripped[7] << 24);
  assert.equal(riffSize, stripped.length - 8);
  assert.equal(String.fromCharCode(...stripped.slice(0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...stripped.slice(8, 12)), 'WEBP');
});

test('the dispatcher chooses the format from bytes or MIME', () => {
  for (const [input, mime] of [
    [makeJpeg(), 'image/jpeg'],
    [makePng(), 'image/png'],
    [makeWebp(), 'image/webp'],
  ]) {
    assert.ok(metadataReport(input, mime).length > 0);
    const output = stripImageMetadata(input, mime);
    assert.deepEqual(metadataReport(output, mime), []);
  }
  assert.deepEqual(metadataReport(new Uint8Array([1, 2, 3])), []);
});
