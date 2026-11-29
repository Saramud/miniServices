import test from 'node:test';
import assert from 'node:assert/strict';

import { composePdf } from '../dist/pechat-na-a4/lib/pdf-document.js';
import { calibrationPageContent } from '../dist/pechat-na-a4/lib/pdf-content.js';
import { PdfBuilder } from '../dist/pechat-na-a4/lib/pdf.js';
import { computeLayout } from '../dist/pechat-na-a4/lib/layout.js';

function latin1(bytes) {
  return Buffer.from(bytes).toString('latin1');
}

function parseReferenceTable(bytes) {
  const text = latin1(bytes);
  const startxrefMatch = text.match(/startxref\s+(\d+)\s+%%EOF\s*$/);
  assert.ok(startxrefMatch, 'в конце PDF должен быть startxref');
  const xrefOffset = Number(startxrefMatch[1]);
  assert.equal(text.slice(xrefOffset, xrefOffset + 5), 'xref\n');

  const lines = text.slice(xrefOffset).split('\n');
  const size = Number(lines[1].split(' ')[1]);
  assert.ok(size > 1);

  const offsets = [];
  for (let id = 1; id < size; id += 1) {
    const entry = lines[2 + id];
    assert.match(entry, /^\d{10} 00000 n $/);
    offsets.push({
      id,
      offset: Number(entry.slice(0, 10)),
      expectedPrefix: `${id} 0 obj`,
    });
  }

  return { text, xrefOffset, offsets };
}

test('PDF writer создаёт корректные байтовые смещения xref', () => {
  const pdf = new PdfBuilder({ title: 'Тестовая печать' });
  const image = new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    0xff, 0xd9,
  ]);
  const imageId = pdf.addJpegImage(image, { width: 16, height: 9 });
  pdf.addPage({
    widthPt: 595.276,
    heightPt: 841.89,
    content: 'q 1 0 0 1 10 10 cm /Im Do Q',
    xobjects: { Im: imageId },
  });

  const bytes = pdf.toUint8Array();
  const { text, xrefOffset, offsets } = parseReferenceTable(bytes);

  assert.ok(text.startsWith('%PDF-1.4\n'));
  assert.match(text, /\/Count 1/);
  assert.match(text, /\/MediaBox \[0 0 595\.276 841\.89\]/);
  assert.match(text, /\/Subtype \/Image/);

  for (const entry of offsets) {
    assert.equal(
      text.slice(entry.offset, entry.offset + entry.expectedPrefix.length),
      entry.expectedPrefix,
      `объект ${entry.id} должен начинаться со своего смещения`,
    );
  }

  // Every stream /Length must match the bytes between stream and endstream.
  for (const entry of offsets) {
    const end = entry.id < offsets.length ? offsets[entry.id].offset : xrefOffset;
    const objectText = text.slice(entry.offset, end);
    const lengthMatch = objectText.match(/\/Length (\d+)/);
    if (!lengthMatch) continue;

    const streamStart = objectText.indexOf('stream\n') + 'stream\n'.length;
    const streamEnd = objectText.indexOf('\nendstream\n');
    assert.ok(streamStart > 6 && streamEnd > streamStart);
    assert.equal(
      Number(lengthMatch[1]),
      streamEnd - streamStart,
      `длина потока объекта ${entry.id}`,
    );
  }

  assert.ok(xrefOffset < bytes.length);
});

test('composePdf: 6 листов + калибровка = 7 страниц A4', () => {
  const layout = computeLayout({
    imageWidthPx: 4000,
    imageHeightPx: 3000,
    targetWidthCm: 40,
    orientation: 'portrait',
    marginMm: 10,
    overlapMm: 10,
    calibration: true,
  });

  const fakeJpeg = {
    bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]),
    widthPx: 8,
    heightPx: 6,
  };
  const labels = layout.tiles.map((_, index) => ({
    ...fakeJpeg,
    widthPx: 1417,
    heightPx: 65 + index,
  }));

  const bytes = composePdf({
    layout,
    imageJpeg: { ...fakeJpeg, widthPx: 4000, heightPx: 3000 },
    labels,
    calibrationLabels: {
      title: { ...fakeJpeg, widthPx: 1417, heightPx: 65 },
      hint: { ...fakeJpeg, widthPx: 1772, heightPx: 71 },
    },
  });
  const { text, offsets } = parseReferenceTable(bytes);

  assert.match(text, /\/Count 7/);
  assert.equal((text.match(/\/Type \/Page /g) || []).length, 7);
  assert.equal((text.match(/\/MediaBox \[0 0 595\.276 841\.89\]/g) || []).length, 7);
  assert.equal((text.match(/\/Subtype \/Image/g) || []).length, 9);

  // 400 mm and 300 mm in PDF points, placed at 1:1.
  assert.match(text, /1133\.858 0 0 850\.394/);
  // 50 mm calibration square.
  assert.match(text, / 141\.732 141\.732 re f/);

  for (const entry of offsets) {
    assert.equal(
      text.slice(entry.offset, entry.offset + entry.expectedPrefix.length),
      entry.expectedPrefix,
    );
  }
});

test('composePdf: альбомный MediaBox и число страниц', () => {
  const layout = computeLayout({
    imageWidthPx: 4000,
    imageHeightPx: 3000,
    targetWidthCm: 40,
    orientation: 'landscape',
    marginMm: 10,
    overlapMm: 10,
    calibration: false,
  });
  const fakeJpeg = {
    bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    widthPx: 1,
    heightPx: 1,
  };

  const bytes = composePdf({
    layout,
    imageJpeg: fakeJpeg,
    labels: layout.tiles.map(() => fakeJpeg),
  });
  const { text } = parseReferenceTable(bytes);

  assert.match(text, /\/Count 4/);
  assert.equal((text.match(/\/MediaBox \[0 0 841\.89 595\.276\]/g) || []).length, 4);
});

test('калибровочная страница не ссылается на artwork-изображение', () => {
  const layout = computeLayout({
    imageWidthPx: 4000,
    imageHeightPx: 3000,
    targetWidthCm: 40,
    orientation: 'portrait',
    marginMm: 10,
    overlapMm: 10,
    calibration: true,
  });
  const content = calibrationPageContent(layout);

  assert.match(content, /re f/);
  assert.match(content, /\/LbT Do/);
  assert.match(content, /\/LbH Do/);
  assert.equal(content.includes('/Im Do'), false);
  assert.equal(content.includes('/Im '), false);
});

test('composePdf проверяет количество меток', () => {
  const layout = computeLayout({
    imageWidthPx: 4000,
    imageHeightPx: 3000,
    targetWidthCm: 40,
    orientation: 'portrait',
    marginMm: 10,
    overlapMm: 10,
    calibration: false,
  });
  const fakeJpeg = {
    bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    widthPx: 1,
    heightPx: 1,
  };

  assert.throws(
    () => composePdf({ layout, imageJpeg: fakeJpeg, labels: [] }),
    /меток/,
  );
});
