import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  MAX_PDF_BYTES,
  MAX_PDF_FILES,
  MAX_PDF_PAGES,
  PdfToolError,
  assertPdfCollection,
  assertPdfSignature,
  extractPdfPages,
  inspectPdf,
  mergePdfs,
  organizePdf,
  parseRanges,
  pdfDownloadName,
  sanitizePdfBase,
  splitPdf,
  uniquePageNumbers,
} from '../dist/shared/pdf-tools.js';
import {
  PDFDocument,
  StandardFonts,
  degrees,
  rgb,
} from '../dist/shared/vendor/pdf/pdf-lib.esm.min.js';

const sizes = [[300, 200], [200, 300], [400, 200], [250, 250]];

async function makePdf({ pages = 3, title = '', rotations = [] } = {}) {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < pages; index += 1) {
    const page = document.addPage(sizes[index % sizes.length]);
    page.drawText(`Page ${index + 1} text`, {
      x: 20,
      y: 50,
      size: 12,
      font,
      color: rgb(0, 0, 0),
    });
    if (rotations[index]) page.setRotation(degrees(rotations[index]));
  }
  if (title) document.setTitle(title);
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

async function load(bytes) {
  return PDFDocument.load(bytes, { ignoreEncryption: false, updateMetadata: false });
}

async function pageTexts(bytes) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: bytes, isEvalSupported: false });
  const document = await task.promise;
  const texts = [];
  for (let page = 1; page <= document.numPages; page += 1) {
    const content = await (await document.getPage(page)).getTextContent();
    texts.push(content.items.map((item) => item.str).join(' '));
  }
  await task.destroy();
  return texts;
}

test('signature check accepts a real PDF and rejects other bytes', async () => {
  const bytes = await makePdf({ pages: 1 });
  assert.equal(await assertPdfSignature(new Blob([bytes])), 0);
  await assert.rejects(
    () => assertPdfSignature(new Blob(['not a pdf'], { type: 'application/pdf' })),
    (error) => error instanceof PdfToolError && error.code === 'format',
  );
});

test('inspection reports page sizes, rotation and Cyrillic metadata', async () => {
  const bytes = await makePdf({ pages: 3, title: 'Документ', rotations: [90] });
  const info = await inspectPdf(bytes);
  assert.equal(info.pageCount, 3);
  assert.deepEqual(info.sizes.map((page) => [page.width, page.height]), sizes.slice(0, 3));
  assert.equal(info.sizes[0].rotation, 90);
  assert.equal(info.title, 'Документ');
});

test('merge copies pages in order without rasterising and preserves text', async () => {
  const first = await makePdf({ pages: 2, title: 'First' });
  const second = await makePdf({ pages: 1, title: 'Second' });
  const result = await mergePdfs([
    { bytes: first, name: 'first.pdf', size: first.byteLength },
    { bytes: second, name: 'second.pdf', size: second.byteLength },
  ]);
  const document = await load(result.bytes);
  assert.equal(document.getPageCount(), 3);
  assert.deepEqual(document.getPages().map((page) => page.getSize()), [
    { width: 300, height: 200 },
    { width: 200, height: 300 },
    { width: 300, height: 200 },
  ]);
  assert.deepEqual(await pageTexts(result.bytes), [
    'Page 1 text',
    'Page 2 text',
    'Page 1 text',
  ]);
});

test('broken and encrypted PDFs fail with explicit codes', async () => {
  const valid = await makePdf({ pages: 1 });
  await assert.rejects(
    () => inspectPdf(valid.slice(0, 80)),
    (error) => error instanceof PdfToolError && error.code === 'broken',
  );
  const encrypted = new Uint8Array(fs.readFileSync('tests/fixtures/encrypted.pdf'));
  await assert.rejects(
    () => inspectPdf(encrypted),
    (error) => error instanceof PdfToolError && error.code === 'encrypted',
  );
});

test('ranges are 1-based, ordered and reject overlaps or out-of-bounds pages', () => {
  assert.deepEqual(parseRanges('1-3, 5, 8-9', 10), [
    { start: 1, end: 3 },
    { start: 5, end: 5 },
    { start: 8, end: 9 },
  ]);
  for (const [value, code] of [
    ['', 'range-empty'],
    ['0-2', 'range-bounds'],
    ['5-3', 'range-reversed'],
    ['1-3, 3-4', 'range-overlap'],
    ['1-3, 2', 'range-overlap'],
    ['1-11', 'range-bounds'],
    ['one', 'range-format'],
  ]) {
    assert.throws(() => parseRanges(value, 10), (error) => error.code === code, value);
  }
  assert.deepEqual(uniquePageNumbers([3, 1, 3, 2], 4), [1, 2, 3]);
  assert.throws(() => uniquePageNumbers([], 4), (error) => error.code === 'selection-empty');
  assert.throws(() => uniquePageNumbers([5], 4), (error) => error.code === 'selection-bounds');
});

test('split each page produces one-page PDFs in order', async () => {
  const bytes = await makePdf({ pages: 3, rotations: [0, 90, 0] });
  const result = await splitPdf(bytes, { mode: 'each' });
  assert.equal(result.results.length, 3);
  for (let index = 0; index < 3; index += 1) {
    const document = await load(result.results[index].bytes);
    assert.equal(document.getPageCount(), 1);
    assert.deepEqual(document.getPage(0).getSize(), {
      width: sizes[index][0],
      height: sizes[index][1],
    });
  }
  assert.equal(result.results[1].suffix, '-02');
});

test('split ranges and selected pages create one PDF per requested group', async () => {
  const bytes = await makePdf({ pages: 5 });
  const ranges = await splitPdf(bytes, { mode: 'ranges', ranges: '1-2, 4' });
  assert.equal(ranges.results.length, 2);
  assert.equal((await load(ranges.results[0].bytes)).getPageCount(), 2);
  assert.equal((await load(ranges.results[1].bytes)).getPageCount(), 1);

  const selected = await splitPdf(bytes, { mode: 'selected', pages: [5, 2, 2] });
  const document = await load(selected.results[0].bytes);
  assert.equal(document.getPageCount(), 2);
  assert.deepEqual(await pageTexts(selected.results[0].bytes), ['Page 2 text', 'Page 5 text']);
});

test('organize reorders, rotates and removes pages while keeping boxes', async () => {
  const bytes = await makePdf({ pages: 4, rotations: [0, 90, 0, 270] });
  const plan = [
    { sourceIndex: 2, rotation: 90 },
    { sourceIndex: 0, rotation: 0 },
    { sourceIndex: 3, rotation: 90 },
  ];
  const result = await organizePdf(bytes, plan);
  const document = await load(result.bytes);
  assert.equal(document.getPageCount(), 3);
  assert.deepEqual(document.getPages().map((page) => page.getSize()), [
    { width: 400, height: 200 },
    { width: 300, height: 200 },
    { width: 250, height: 250 },
  ]);
  assert.deepEqual(document.getPages().map((page) => page.getRotation().angle), [90, 0, 0]);
  assert.deepEqual(await pageTexts(result.bytes), [
    'Page 3 text',
    'Page 1 text',
    'Page 4 text',
  ]);
});

test('organize keeps MediaBox and CropBox and never exports an empty plan', async () => {
  const document = await PDFDocument.create();
  const page = document.addPage([500, 400]);
  page.setCropBox(20, 30, 300, 200);
  page.setMediaBox(0, 0, 500, 400);
  const bytes = new Uint8Array(await document.save({ useObjectStreams: false }));
  const result = await organizePdf(bytes, [{ sourceIndex: 0, rotation: 180 }]);
  const output = await load(result.bytes);
  const outputPage = output.getPage(0);
  assert.deepEqual(outputPage.getMediaBox(), { x: 0, y: 0, width: 500, height: 400 });
  assert.deepEqual(outputPage.getCropBox(), { x: 20, y: 30, width: 300, height: 200 });
  assert.equal(outputPage.getRotation().angle, 180);
  await assert.rejects(
    () => organizePdf(bytes, []),
    (error) => error.code === 'empty-export',
  );
});

test('extractPdfPages and names stay safe and bounded', async () => {
  const bytes = await makePdf({ pages: 3 });
  const extracted = await extractPdfPages(bytes, [3, 1]);
  assert.equal((await load(extracted.bytes)).getPageCount(), 2);
  assert.equal(sanitizePdfBase('../../Мои документы.pdf'), 'Мои-документы');
  assert.equal(sanitizePdfBase('..'), 'document');
  assert.equal(pdfDownloadName('Мои документы.pdf', '-split'), 'Мои-документы-split.pdf');

  assert.throws(
    () => assertPdfCollection(Array.from({ length: MAX_PDF_FILES + 1 }, () => ({ size: 1 }))),
    (error) => error.code === 'count',
  );
  assert.throws(
    () => assertPdfCollection([{ size: MAX_PDF_BYTES + 1 }]),
    (error) => error.code === 'total-size',
  );
  assert.throws(() => assertPdfCollection([]), (error) => error.code === 'no-files');
  assert.equal(MAX_PDF_PAGES, 200);
});
