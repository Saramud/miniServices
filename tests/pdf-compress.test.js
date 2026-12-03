import test from 'node:test';
import assert from 'node:assert/strict';

import {
  COMPRESS_ATTEMPTS,
  structuralCompress,
} from '../dist/shared/pdf-compress.js';
import { inspectPdf } from '../dist/shared/pdf-tools.js';
import { PDFDocument, StandardFonts, rgb } from '../dist/shared/vendor/pdf/pdf-lib.esm.min.js';

async function makePdf(pages = 3) {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < pages; index += 1) {
    const page = document.addPage([300 + index * 10, 400]);
    page.drawText(`Compression fixture page ${index + 1}`, {
      x: 20,
      y: 300,
      size: 13,
      font,
      color: rgb(0, 0, 0),
    });
  }
  document.setTitle('Compression fixture');
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

test('structural compression re-saves a valid PDF with the same pages', async () => {
  const input = await makePdf(3);
  const before = await inspectPdf(input);
  const output = await structuralCompress(input);
  const after = await inspectPdf(output.bytes);
  assert.equal(output.mode, 'structure');
  assert.equal(output.pageCount, before.pageCount);
  assert.equal(after.pageCount, 3);
  assert.deepEqual(
    after.sizes.map((page) => [page.width, page.height]),
    before.sizes.map((page) => [page.width, page.height]),
  );
  assert.equal(after.title, 'Compression fixture');
});

test('scan attempts get smaller and smaller but remain bounded', () => {
  assert.ok(COMPRESS_ATTEMPTS.length >= 4);
  for (let index = 1; index < COMPRESS_ATTEMPTS.length; index += 1) {
    assert.ok(COMPRESS_ATTEMPTS[index].maxSide < COMPRESS_ATTEMPTS[index - 1].maxSide);
    assert.ok(COMPRESS_ATTEMPTS[index].quality < COMPRESS_ATTEMPTS[index - 1].quality);
  }
  assert.ok(COMPRESS_ATTEMPTS.every((attempt) => attempt.quality > 0 && attempt.maxSide > 0));
});
