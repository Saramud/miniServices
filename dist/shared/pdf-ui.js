/** Small shared presentation helpers for the three PDF pages. */

import { triggerDownload } from './image-tools.js';
import { openPdfPreview } from './pdf-preview.js';
import { PdfToolError } from './pdf-tools.js';

export function formatPdfBytes(bytes, en = false) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  const value = (number, digits) => {
    const text = (Math.round(number * 10 ** digits) / 10 ** digits).toFixed(digits)
      .replace(/\.?0+$/, '');
    return en ? text : text.replace('.', ',');
  };
  if (bytes < 1024) return `${Math.round(bytes)} ${en ? 'B' : 'Б'}`;
  if (bytes < 1024 * 1024) return `${value(bytes / 1024, 1)} ${en ? 'KB' : 'КБ'}`;
  return `${value(bytes / 1024 ** 2, 2)} ${en ? 'MB' : 'МБ'}`;
}

export function formatPdfMegabytes(bytes, en = false) {
  const text = (Math.round(bytes / 1_000_000 * 100) / 100).toFixed(2).replace(/\.?0+$/, '');
  return `${en ? text : text.replace('.', ',')} ${en ? 'MB' : 'МБ'}`;
}

export function pdfErrorMessage(error, en = false, context = '') {
  const code = error instanceof PdfToolError ? error.code : String(error?.message || '');
  const messages = {
    format: ['это не PDF. Выберите файл с расширением .pdf', 'this is not a PDF. Choose a .pdf file'],
    encrypted: ['PDF защищён паролем. Снимите защиту в программе, которая его создала, и выберите снова', 'the PDF is password-protected. Remove the protection in the app that created it and try again'],
    broken: ['PDF повреждён или не читается. Откройте его в другой программе и пересохраните', 'the PDF is damaged or unreadable. Open it in another app and save a new copy'],
    empty: ['в PDF нет страниц', 'the PDF has no pages'],
    count: ['не больше 10 PDF за один раз', 'up to 10 PDFs at a time'],
    'total-size': ['суммарный размер PDF больше 100 МиБ. Уберите часть файлов', 'the PDFs are larger than 100 MiB together. Remove some files'],
    'no-files': ['сначала выберите PDF', 'choose a PDF first'],
    pages: ['в сумме больше 200 страниц. Уберите часть файлов', 'more than 200 pages in total. Remove some files'],
    range: ['проверьте диапазоны страниц', 'check the page ranges'],
    'range-empty': ['введите диапазоны, например 1–3, 5', 'enter ranges such as 1–3, 5'],
    'range-format': ['диапазоны записывают как 1–3, 5 или 8–10', 'write ranges as 1–3, 5 or 8–10'],
    'range-bounds': ['диапазон выходит за пределы документа', 'a range is outside the document'],
    'range-reversed': ['начало диапазона больше конца', 'a range starts after it ends'],
    'range-overlap': ['диапазоны пересекаются. Укажите разные страницы', 'ranges overlap. Choose different pages'],
    'selection-empty': ['выберите хотя бы одну страницу', 'select at least one page'],
    'selection-bounds': ['выбрана несуществующая страница', 'a selected page does not exist'],
    'empty-export': ['нельзя сохранить PDF без страниц. Верните хотя бы одну', 'cannot save a PDF with no pages. Restore at least one'],
    'plan-duplicate': ['одна страница попала в результат дважды', 'a page appears twice in the result'],
    'plan-rotation': ['поворот должен быть кратен 90°', 'rotation must be a multiple of 90°'],
    mode: ['выберите способ разделения', 'choose how to split the PDF'],
    'pdf-busy': ['другая операция с PDF ещё выполняется. Дождитесь её окончания', 'another PDF operation is still running. Wait for it to finish'],
    preview: ['не удалось показать страницы. Сам PDF можно обработать без предпросмотра', 'the pages could not be previewed. The PDF can still be processed without a preview'],
    read: ['не удалось прочитать файл. Выберите его снова', 'the file could not be read. Choose it again'],
    size: ['файл больше 25 МиБ. Уменьшите его', 'the file is larger than 25 MiB. Reduce it'],
  };
  const pair = messages[code] || (code.startsWith('preview:')
    ? messages.preview
    : ['не удалось выполнить операцию с PDF. Проверьте файл и повторите', 'the PDF operation failed. Check the file and try again']);
  const message = en ? pair[1] : pair[0];
  return context ? `${context}: ${message}` : message;
}

export function downloadPdfBytes(bytes, filename) {
  triggerDownload(new Blob([bytes], { type: 'application/pdf' }), filename);
}

export function downloadBlob(blob, filename) {
  triggerDownload(blob, filename);
}

export function createCanvas(side = 220) {
  const canvas = document.createElement('canvas');
  canvas.width = side;
  canvas.height = Math.round(side * 1.25);
  canvas.className = 'pdf-page__canvas';
  return canvas;
}

export function setStatus(element, message, kind = '') {
  element.textContent = message;
  element.classList.toggle('is-error', kind === 'is-error');
  element.classList.toggle('is-success', kind === 'is-success');
}

export function plural(count, one, few, many) {
  const abs = Math.abs(Math.trunc(count));
  const mod10 = abs % 10;
  const mod100 = abs % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}

/**
 * Renders one page at a time. `makeTile` returns { tile, canvas }; the caller
 * owns the tile markup so split and organize can add checkboxes or controls.
 */
export async function renderThumbnailGrid({
  blob,
  pages,
  container,
  makeTile,
  maxSide = 240,
  signal,
  onRendered = () => {},
}) {
  const preview = await openPdfPreview(blob);
  try {
    for (const page of pages) {
      if (signal?.aborted) return;
      const { tile, canvas } = makeTile(page);
      container.append(tile);
      try {
        await preview.renderPage(page.pageNumber, canvas, {
          maxSide,
          rotation: page.rotation || 0,
        });
        onRendered(page, tile, canvas);
      } catch (error) {
        if (signal?.aborted) return;
        tile.classList.add('is-preview-error');
        const note = document.createElement('span');
        note.className = 'pdf-page__note';
        note.textContent = 'PDF';
        tile.append(note);
        onRendered(page, tile, canvas);
      }
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  } finally {
    await preview.destroy();
  }
}
