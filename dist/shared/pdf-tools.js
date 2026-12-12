/**
 * Local PDF operations built on the pinned pdf-lib runtime.
 *
 * Standard PDF page operations copy page objects instead of rasterising them.
 * Existing text is never edited. Encrypted files are rejected and PDF
 * JavaScript is never executed. The saved bytes are always parsed again by the
 * caller's preview/tests before a result is announced.
 */

import { PDFDocument, degrees } from './vendor/pdf/pdf-lib.esm.min.js';

import { MAX_PDF_FILES, MAX_PDF_BYTES, MAX_PDF_PAGES, MAX_PDF_PAGE_PIXELS } from './pdf-limits.js';
export { MAX_PDF_FILES, MAX_PDF_BYTES, MAX_PDF_PAGES, MAX_PDF_PAGE_PIXELS };

export class PdfToolError extends Error {
  constructor(code, message = '', detail = '') {
    super(message || code);
    this.name = 'PdfToolError';
    this.code = code;
    this.detail = detail;
  }
}

function bytesView(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  throw new PdfToolError('read');
}

export async function assertPdfSignature(input) {
  const bytes = bytesView(input instanceof Blob ? new Uint8Array(await input.slice(0, 1024).arrayBuffer()) : input);
  let text = '';
  for (let index = 0; index < Math.min(bytes.length, 1024); index += 1) {
    text += String.fromCharCode(bytes[index]);
  }
  const offset = text.indexOf('%PDF-');
  if (offset < 0) throw new PdfToolError('format');
  return offset;
}

async function readBlob(blob) {
  if (blob instanceof Uint8Array) return blob;
  if (blob instanceof ArrayBuffer) return new Uint8Array(blob);
  if (blob instanceof Blob) return new Uint8Array(await blob.arrayBuffer());
  throw new PdfToolError('read');
}

export async function loadPdf(input) {
  const bytes = await readBlob(input);
  await assertPdfSignature(bytes);
  let document;
  try {
    document = await PDFDocument.load(bytes, {
      ignoreEncryption: false,
      updateMetadata: false,
    });
  } catch (error) {
    if (error?.name === 'EncryptedPDFError' || /encrypt/i.test(error?.message || '')) {
      throw new PdfToolError('encrypted');
    }
    throw new PdfToolError('broken', '', error?.message || '');
  }
  let pageCount;
  try {
    pageCount = document.getPageCount();
  } catch (error) {
    throw new PdfToolError('broken', '', error?.message || '');
  }
  if (pageCount < 1) throw new PdfToolError('empty');
  return { document, bytes };
}

export async function inspectPdf(input) {
  const { document } = await loadPdf(input);
  const sizes = document.getPages().map((page) => {
    const size = page.getSize();
    return {
      width: Math.round(size.width * 100) / 100,
      height: Math.round(size.height * 100) / 100,
      rotation: page.getRotation().angle || 0,
    };
  });
  const title = document.getTitle() || '';
  return { pageCount: sizes.length, sizes, title };
}

export function assertPdfCollection(files) {
  if (!files.length) throw new PdfToolError('no-files');
  if (files.length > MAX_PDF_FILES) throw new PdfToolError('count');
  const total = files.reduce((sum, file) => sum +
    (file.size || file.bytes?.byteLength || file.byteLength || 0), 0);
  if (total > MAX_PDF_BYTES) throw new PdfToolError('total-size');
}

export function sanitizePdfBase(name, fallback = 'document') {
  const base = String(name || '')
    .replace(/\.[^.]+$/, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.\s-]+|[.\s-]+$/g, '')
    .slice(0, 70);
  return base || fallback;
}

export function pdfDownloadName(name, suffix = '') {
  const base = sanitizePdfBase(name, 'document');
  return `${base}${suffix}.pdf`;
}

async function save(document) {
  return document.save({ useObjectStreams: false, addDefaultPage: false });
}

async function loadCollection(entries) {
  const loaded = [];
  let pages = 0;
  for (const entry of entries) {
    const { document } = await loadPdf(entry.bytes);
    const count = document.getPageCount();
    pages += count;
    if (pages > MAX_PDF_PAGES) throw new PdfToolError('pages');
    loaded.push({ ...entry, document, pageCount: count });
  }
  return loaded;
}

/** Copies pages in the caller's order. No image re-encoding takes place. */
export async function mergePdfs(entries, { onProgress = () => {} } = {}) {
  assertPdfCollection(entries);
  const loaded = await loadCollection(entries);
  const target = await PDFDocument.create();
  target.setProducer('miniServices');
  const firstTitle = loaded[0]?.document.getTitle();
  if (firstTitle) target.setTitle(firstTitle);

  let copied = 0;
  for (let index = 0; index < loaded.length; index += 1) {
    const item = loaded[index];
    const pages = await target.copyPages(
      item.document,
      item.document.getPageIndices(),
    );
    for (const page of pages) target.addPage(page);
    copied += item.pageCount;
    onProgress({ item: index + 1, items: loaded.length, pages: copied });
  }
  const bytes = await save(target);
  return { bytes, pageCount: target.getPageCount(), sources: loaded.length };
}

/**
 * Parses 1-based ranges such as "1-3, 5, 8-9". Empty pieces, reversed ranges,
 * out-of-bounds values and overlapping ranges are rejected instead of silently
 * producing missing or duplicated pages.
 */
export function parseRanges(text, pageCount) {
  const raw = String(text || '').trim();
  if (!raw) throw new PdfToolError('range-empty');
  const ranges = [];
  for (const piece of raw.split(',')) {
    const token = piece.trim();
    if (!token) throw new PdfToolError('range-empty');
    const match = token.match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/);
    if (!match) throw new PdfToolError('range-format', token);
    const start = Number(match[1]);
    const end = match[2] ? Number(match[2]) : start;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < 1) {
      throw new PdfToolError('range-bounds');
    }
    if (start > end) throw new PdfToolError('range-reversed', token);
    if (end > pageCount) throw new PdfToolError('range-bounds');
    ranges.push({ start, end });
  }
  ranges.sort((left, right) => left.start - right.start || left.end - right.end);
  for (let index = 1; index < ranges.length; index += 1) {
    if (ranges[index].start <= ranges[index - 1].end) {
      throw new PdfToolError('range-overlap');
    }
  }
  return ranges;
}

export function uniquePageNumbers(pages, pageCount) {
  const selected = [...new Set((pages || []).map(Number))].sort((left, right) => left - right);
  if (!selected.length) throw new PdfToolError('selection-empty');
  if (selected.some((page) => !Number.isInteger(page) || page < 1 || page > pageCount)) {
    throw new PdfToolError('selection-bounds');
  }
  return selected;
}

async function extractPages(source, pageNumbers) {
  const target = await PDFDocument.create();
  target.setProducer('miniServices');
  const pages = await target.copyPages(
    source,
    pageNumbers.map((page) => page - 1),
  );
  for (const page of pages) target.addPage(page);
  return save(target);
}

export async function splitPdf(bytes, { mode = 'each', ranges = '', pages = [] } = {}) {
  const { document } = await loadPdf(bytes);
  const count = document.getPageCount();
  const results = [];

  if (mode === 'each') {
    for (let page = 1; page <= count; page += 1) {
      results.push({
        page,
        bytes: await extractPages(document, [page]),
        suffix: `-${String(page).padStart(2, '0')}`,
      });
    }
    return { count, results, mode };
  }

  if (mode === 'ranges') {
    const parsed = parseRanges(ranges, count);
    for (let index = 0; index < parsed.length; index += 1) {
      const { start, end } = parsed[index];
      const pageNumbers = [];
      for (let page = start; page <= end; page += 1) pageNumbers.push(page);
      results.push({
        page: start,
        bytes: await extractPages(document, pageNumbers),
        suffix: start === end ? `-${String(start).padStart(2, '0')}` : `-${start}-${end}`,
      });
    }
    return { count, results, mode };
  }

  if (mode === 'selected') {
    const selected = uniquePageNumbers(pages, count);
    results.push({
      page: selected[0],
      bytes: await extractPages(document, selected),
      suffix: '-selected',
      pages: selected,
    });
    return { count, results, mode };
  }

  throw new PdfToolError('mode');
}

/**
 * plan: [{ sourceIndex: 0-based, rotation: 0 | 90 | 180 | 270 }]
 * Only pages present in the plan are exported. MediaBox/CropBox come from
 * pdf-lib's copy; the extra rotation is added to the existing page rotation.
 */
export async function organizePdf(bytes, plan) {
  if (!Array.isArray(plan) || !plan.length) throw new PdfToolError('empty-export');
  const { document } = await loadPdf(bytes);
  const count = document.getPageCount();
  const seen = new Set();
  for (const item of plan) {
    if (!Number.isInteger(item.sourceIndex) || item.sourceIndex < 0 || item.sourceIndex >= count) {
      throw new PdfToolError('plan');
    }
    if (seen.has(item.sourceIndex)) throw new PdfToolError('plan-duplicate');
    seen.add(item.sourceIndex);
    if (![0, 90, 180, 270].includes(((Number(item.rotation) || 0) % 360 + 360) % 360)) {
      throw new PdfToolError('plan-rotation');
    }
  }

  const target = await PDFDocument.create();
  target.setProducer('miniServices');
  const pages = await target.copyPages(
    document,
    plan.map((item) => item.sourceIndex),
  );
  pages.forEach((page, index) => {
    const extra = ((Number(plan[index].rotation) || 0) % 360 + 360) % 360;
    if (extra) page.setRotation(degrees((page.getRotation().angle + extra) % 360));
    target.addPage(page);
  });
  const saved = await save(target);
  return { bytes: saved, pageCount: target.getPageCount(), sizes: target.getPages().map((page) => page.getSize()) };
}

export async function extractPdfPages(bytes, pageNumbers) {
  const { document } = await loadPdf(bytes);
  const selected = uniquePageNumbers(pageNumbers, document.getPageCount());
  return { bytes: await extractPages(document, selected), pages: selected };
}
