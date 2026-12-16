import { initLanguage } from '../shared/lang.js';
import { isActiveView } from '../shared/nav-guard.js';
import { bindFilePicker, setToolState } from '../shared/tool-ui.js';
import { registerDestination, bindOutputAction } from '../shared/handoff.js';
import { registerResultAction } from '../shared/files-action.js';
import {
  MAX_PDF_BYTES,
  MAX_PDF_PAGES,
  PdfToolError,
  inspectPdf,
  pdfDownloadName,
  sanitizePdfBase,
  parseRanges,
  uniquePageNumbers,
} from '../shared/pdf-tools.js';
import { runPdfOperation, runPdfWorkerTask } from '../shared/pdf-worker.js';
import {
  createCanvas,
  downloadBlob,
  formatPdfBytes,
  pdfErrorMessage,
  plural,
  renderThumbnailGrid,
  setStatus,
} from '../shared/pdf-ui.js';
import { buildBlobZip } from '../shared/zip.js';

if (isActiveView(import.meta.url)) {

const IS_EN = String(document.documentElement.lang || 'ru').toLowerCase().startsWith('en');
const t = (ru, en) => (IS_EN ? en : ru);
const $ = (id) => document.getElementById(id);

const el = {
  fileInput: $('fileInput'),
  dropzone: $('dropzone'),
  fileStatus: $('fileStatus'),
  fileErrors: $('fileErrors'),
  pageGrid: $('pageGrid'),
  pagesStatus: $('pagesStatus'),
  modeInputs: document.querySelectorAll('input[name="splitMode"]'),
  rangeField: $('rangeField'),
  ranges: $('ranges'),
  rangesError: $('rangesError'),
  selectTools: $('selectTools'),
  selectAll: $('selectAll'),
  selectNone: $('selectNone'),
  selectedCount: $('selectedCount'),
  splitBtn: $('splitBtn'),
  processStatus: $('processStatus'),
  processError: $('processError'),
  resultEmpty: $('resultEmpty'),
  resultBody: $('resultBody'),
  resultBadge: $('resultBadge'),
  resultName: $('resultName'),
  resultMeta: $('resultMeta'),
  downloadBtn: $('downloadBtn'),
  continueOrganize: $('continueOrganize'),
  clearAll: $('clearAll'),
};
const pageBody = el.dropzone.closest('body');
const state = {
  file: null,
  info: null,
  result: null,
  busy: false,
  selection: new Set(),
  generation: 0,
  previewController: null,
};

const showSelected = bindFilePicker(el.fileInput, el.dropzone, addFiles, {
  blocked: () => state.busy,
  limits: t(
    `Один PDF до ${MAX_PDF_BYTES / 1024 ** 2} МиБ и ${MAX_PDF_PAGES} страниц.`,
    `One PDF up to ${MAX_PDF_BYTES / 1024 ** 2} MiB and ${MAX_PDF_PAGES} pages.`,
  ),
});

init();

function init() {
  el.splitBtn.addEventListener('click', startSplit);
  el.clearAll.addEventListener('click', () => {
    clearAll();
    el.fileInput.focus();
  });
  for (const input of el.modeInputs) input.addEventListener('change', onModeChange);
  el.ranges.addEventListener('input', () => {
    el.rangesError.textContent = '';
    el.rangesError.hidden = true;
    invalidateResult();
  });
  el.selectAll.addEventListener('click', () => {
    if (!state.info) return;
    state.selection = new Set(Array.from({ length: state.info.pageCount }, (_, index) => index));
    renderSelection();
    invalidateResult();
  });
  el.selectNone.addEventListener('click', () => {
    state.selection.clear();
    renderSelection();
    invalidateResult();
  });
  el.pageGrid.addEventListener('change', (event) => {
    const input = event.target.closest('input[data-page]');
    if (!input) return;
    const page = Number(input.dataset.page);
    if (input.checked) state.selection.add(page);
    else state.selection.delete(page);
    renderSelection();
    invalidateResult();
  });
  bindOutputAction(el.continueOrganize, getOutputs, showProcessError);
  registerDestination(pageBody, {
    hasInputs: () => Boolean(state.file),
    busy: () => state.busy,
    canAdd: false,
    report: (text) => setStatus(el.fileStatus, text, 'is-error'),
    acceptInputs: (files) => addFiles(files, { replace: true }),
  });
  registerResultAction(getOutputs, {
    rename([filename]) { state.result.filename = filename; updateResult(); },
  });
  initLanguage();
  render();
}

function getOutputs() {
  if (!state.result) return [];
  if (state.result.kind === 'zip') {
    return [{
      blob: state.result.blob,
      filename: state.result.filename,
      kind: 'archive',
      mime: 'application/zip',
      metadata: { files: state.result.count },
    }];
  }
  return [{
    blob: state.result.blob,
    filename: state.result.filename,
    kind: 'pdf',
    mime: 'application/pdf',
    metadata: { pageCount: state.result.pages },
  }];
}

function showProcessError(text) {
  el.processError.textContent = text;
  el.processError.hidden = false;
}

function clearProcessError() {
  el.processError.textContent = '';
  el.processError.hidden = true;
}

function mode() {
  for (const input of el.modeInputs) if (input.checked) return input.value;
  return 'each';
}

async function addFiles(files, { replace = false } = {}) {
  if (state.busy) return;
  const file = files[0];
  if (!file) return;
  const generation = state.generation;
  if (!replace && state.file) {
    setStatus(el.fileStatus, t(
      'Здесь уже открыт PDF. Уберите его, чтобы выбрать другой.',
      'A PDF is already open. Remove it to choose another one.',
    ), 'is-error');
    return;
  }
  el.fileErrors.replaceChildren();
  el.fileErrors.hidden = true;
  clearProcessError();
  setStatus(el.fileStatus, t('Проверяем PDF…', 'Checking PDF…'));
  try {
    if (file.size > MAX_PDF_BYTES) throw new PdfToolError('size');
    const info = await inspectPdf(file);
    if (generation !== state.generation) return;
    if (info.pageCount > MAX_PDF_PAGES) throw new PdfToolError('pages');
    state.file = file;
    state.info = info;
    state.selection = new Set();
    invalidateResult();
    setStatus(el.fileStatus, t(
      `Открыт PDF: ${file.name} · ${plural(info.pageCount, 'страница', 'страницы', 'страниц')}, ${formatPdfBytes(file.size, false)}.`,
      `PDF opened: ${file.name} · ${info.pageCount === 1 ? 'page' : 'pages'}, ${formatPdfBytes(file.size, true)}.`,
    ), 'is-success');
    render();
    await renderPages();
  } catch (error) {
    if (generation !== state.generation) return;
    setStatus(el.fileStatus, '');
    const item = document.createElement('li');
    item.textContent = `${file.name}: ${pdfErrorMessage(error, IS_EN)}.`;
    el.fileErrors.append(item);
    el.fileErrors.hidden = false;
    if (replace) {
      // Keep the old document; a failed replacement never destroys it.
      render();
    }
  }
}

function renderPages() {
  state.previewController?.abort();
  state.previewController = new AbortController();
  el.pageGrid.replaceChildren();
  el.pagesStatus.hidden = false;
  el.pagesStatus.textContent = t('Показываем страницы…', 'Loading page previews…');
  if (!state.file) {
    el.pagesStatus.hidden = true;
    return;
  }
  const pages = Array.from({ length: state.info.pageCount }, (_, index) => ({
    pageNumber: index + 1,
    sourceIndex: index,
  }));
  const makeTile = (page) => {
    const tile = document.createElement('figure');
    tile.className = 'pdf-page';
    tile.dataset.page = String(page.pageNumber);
    const canvas = createCanvas(220);
    const number = document.createElement('figcaption');
    number.className = 'pdf-page__number';
    number.textContent = t(`Стр. ${page.pageNumber}`, `Page ${page.pageNumber}`);
    const label = document.createElement('label');
    label.className = 'pdf-page__check';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.dataset.page = String(page.pageNumber);
    checkbox.setAttribute('aria-label', t(
      `Выбрать страницу ${page.pageNumber}`,
      `Select page ${page.pageNumber}`,
    ));
    label.append(checkbox);
    tile.append(canvas, number, label);
    return { tile, canvas };
  };
  renderThumbnailGrid({
    blob: state.file,
    pages,
    container: el.pageGrid,
    makeTile,
    maxSide: 220,
    signal: state.previewController.signal,
  }).then(() => {
    if (state.previewController?.signal.aborted) return;
    el.pagesStatus.hidden = true;
    renderSelection();
  }).catch((error) => {
    if (state.previewController?.signal.aborted) return;
    el.pagesStatus.textContent = pdfErrorMessage(error, IS_EN);
  });
}

function onModeChange() {
  el.rangeField.hidden = mode() !== 'ranges';
  el.selectTools.hidden = mode() !== 'selected';
  renderSelection();
  invalidateResult();
}

function renderSelection() {
  const selectedMode = mode() === 'selected';
  for (const checkbox of el.pageGrid.querySelectorAll('input[data-page]')) {
    checkbox.closest('.pdf-page__check').hidden = !selectedMode;
    checkbox.checked = state.selection.has(Number(checkbox.dataset.page));
  }
  el.selectedCount.textContent = selectedMode
    ? t(`Выбрано: ${state.selection.size}`, `Selected: ${state.selection.size}`)
    : '';
  updateActions();
}

function render() {
  showSelected(Boolean(state.file));
  setToolState(el.dropzone, {
    hasFile: Boolean(state.file),
    processing: state.busy,
    success: Boolean(state.result),
    error: !el.fileErrors.hidden || !el.processError.hidden,
  });
  updateActions();
  updateResult();
}

function updateActions() {
  if (!state.info) {
    el.splitBtn.disabled = true;
    el.splitBtn.hidden = false;
    return;
  }
  let valid = true;
  if (mode() === 'ranges') {
    try {
      parseRanges(el.ranges.value, state.info.pageCount);
    } catch {
      valid = false;
    }
  }
  if (mode() === 'selected' && !state.selection.size) valid = false;
  if (mode() === 'selected' && state.selection.size) {
    try {
      uniquePageNumbers([...state.selection], state.info.pageCount);
    } catch {
      valid = false;
    }
  }
  el.splitBtn.disabled = !valid || state.busy;
  el.splitBtn.hidden = state.busy;
  el.clearAll.disabled = state.busy;
}

function invalidateResult() {
  state.result = null;
  clearProcessError();
  setStatus(el.processStatus, '');
  updateResult();
  updateActions();
}

function updateResult() {
  const result = state.result;
  pageBody.dataset.pdfResult = String(Boolean(result));
  el.resultEmpty.hidden = Boolean(result);
  el.resultBody.hidden = !result;
  el.resultBadge.textContent = result
    ? t('Готово', 'Ready')
    : state.busy
      ? t('Обрабатываем', 'Processing')
      : t('Локально', 'Local');
  if (!result) return;
  el.resultName.textContent = result.filename;
  el.resultMeta.textContent = result.kind === 'zip'
    ? t(
        `${result.pages} ${plural(result.pages, 'страница', 'страницы', 'страниц')} в ${result.count} PDF · ${formatPdfBytes(result.sizeBytes, false)}`,
        `${result.pages} ${result.pages === 1 ? 'page' : 'pages'} in ${result.count} PDFs · ${formatPdfBytes(result.sizeBytes, true)}`,
      )
    : t(
        `${result.pages} ${plural(result.pages, 'страница', 'страницы', 'страниц')} · ${formatPdfBytes(result.sizeBytes, false)}`,
        `${result.pages} ${result.pages === 1 ? 'page' : 'pages'} · ${formatPdfBytes(result.sizeBytes, true)}`,
      );
  el.downloadBtn.textContent = result.kind === 'zip'
    ? t('Скачать ZIP', 'Download ZIP')
    : t('Скачать PDF', 'Download PDF');
  el.continueOrganize.hidden = result.kind !== 'pdf';
}

async function startSplit() {
  if (state.busy || !state.file) return;
  const selectedMode = mode();
  let ranges = '';
  let pages = [];
  let rangePlan = null;
  try {
    if (selectedMode === 'ranges') {
      ranges = el.ranges.value;
      rangePlan = parseRanges(ranges, state.info.pageCount);
    }
    if (selectedMode === 'selected') pages = uniquePageNumbers([...state.selection], state.info.pageCount);
  } catch (error) {
    if (selectedMode === 'ranges') {
      el.rangesError.textContent = pdfErrorMessage(error, IS_EN);
      el.rangesError.hidden = false;
      el.ranges.focus();
    } else {
      showProcessError(pdfErrorMessage(error, IS_EN));
    }
    return;
  }

  state.busy = true;
  state.result = null;
  clearProcessError();
  setStatus(el.processStatus, t('Разделяем страницы…', 'Splitting pages…'));
  render();
  try {
    const bytes = new Uint8Array(await state.file.arrayBuffer());
    const result = await runPdfOperation('split', () => runPdfWorkerTask('split', {
      bytes,
      options: { mode: selectedMode, ranges, pages },
    }));
    const base = sanitizePdfBase(state.file.name, 'document');
    const rangeCounts = new Map((rangePlan || []).map((range) => [
      range.start === range.end
        ? `-${String(range.start).padStart(2, '0')}`
        : `-${range.start}-${range.end}`,
      range.end - range.start + 1,
    ]));
    for (const item of result.results) {
      const expected = selectedMode === 'each'
        ? 1
        : selectedMode === 'selected'
          ? pages.length
          : rangeCounts.get(item.suffix);
      const info = await inspectPdf(item.bytes);
      if (info.pageCount !== expected) throw new PdfToolError('broken');
    }

    if (result.results.length === 1) {
      const only = result.results[0];
      const filename = pdfDownloadName(base, only.suffix);
      state.result = {
        kind: 'pdf',
        blob: new Blob([only.bytes], { type: 'application/pdf' }),
        filename,
        pages: only.pages?.length || 1,
        count: 1,
        sizeBytes: only.bytes.byteLength,
      };
    } else {
      const entries = result.results.map((item) => ({
        name: pdfDownloadName(base, item.suffix),
        blob: new Blob([item.bytes], { type: 'application/pdf' }),
      }));
      const archive = await buildBlobZip(entries);
      state.result = {
        kind: 'zip',
        blob: archive,
        filename: `${base}-split.zip`,
        pages: result.count,
        count: entries.length,
        sizeBytes: archive.size,
      };
    }
    setStatus(el.processStatus, t(
      `Готово: ${state.result.count} ${plural(state.result.count, 'файл', 'файла', 'файлов')}, ${formatPdfBytes(state.result.sizeBytes, false)}.`,
      `Ready: ${state.result.count} ${state.result.count === 1 ? 'file' : 'files'}, ${formatPdfBytes(state.result.sizeBytes, true)}.`,
    ), 'is-success');
  } catch (error) {
    state.result = null;
    setStatus(el.processStatus, '');
    showProcessError(pdfErrorMessage(error, IS_EN));
    el.splitBtn.focus();
  } finally {
    state.busy = false;
    render();
  }
}

el.downloadBtn.addEventListener('click', () => {
  if (state.result) downloadBlob(state.result.blob, state.result.filename);
});

function clearAll() {
  state.generation += 1;
  state.previewController?.abort();
  state.previewController = null;
  state.file = null;
  state.info = null;
  state.result = null;
  state.busy = false;
  state.selection.clear();
  el.fileInput.value = '';
  el.pageGrid.replaceChildren();
  el.pagesStatus.hidden = true;
  el.fileErrors.replaceChildren();
  el.fileErrors.hidden = true;
  el.ranges.value = '';
  el.rangesError.textContent = '';
  el.rangesError.hidden = true;
  setStatus(el.fileStatus, '');
  setStatus(el.processStatus, '');
  clearProcessError();
  render();
}

}
