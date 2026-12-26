import { initLanguage } from '../shared/lang.js';
import { makeIcon } from '../shared/icons.js';
import { isActiveView } from '../shared/nav-guard.js';
import { bindFilePicker, setToolState } from '../shared/tool-ui.js';
import { registerDestination, bindOutputAction } from '../shared/handoff.js';
import { registerResultAction } from '../shared/files-action.js';
import {
  MAX_PDF_BYTES,
  MAX_PDF_FILES,
  MAX_PDF_PAGES,
  PdfToolError,
  inspectPdf,
  pdfDownloadName,
} from '../shared/pdf-tools.js';
import { runPdfOperation, runPdfWorkerTask } from '../shared/pdf-worker.js';
import {
  downloadPdfBytes,
  formatPdfBytes,
  pdfErrorMessage,
  plural,
  setStatus,
} from '../shared/pdf-ui.js';

if (isActiveView(import.meta.url)) {

const IS_EN = String(document.documentElement.lang || 'ru').toLowerCase().startsWith('en');
const t = (ru, en) => (IS_EN ? en : ru);
const $ = (id) => document.getElementById(id);

const el = {
  fileInput: $('fileInput'),
  dropzone: $('dropzone'),
  fileStatus: $('fileStatus'),
  fileErrors: $('fileErrors'),
  queue: $('queue'),
  mergeBtn: $('mergeBtn'),
  processStatus: $('processStatus'),
  processError: $('processError'),
  resultEmpty: $('resultEmpty'),
  resultBody: $('resultBody'),
  resultBadge: $('resultBadge'),
  resultName: $('resultName'),
  resultMeta: $('resultMeta'),
  downloadBtn: $('downloadBtn'),
  actionBar: $('mergeActionBar'),
  barSummary: $('mergeBarSummary'),
  startOver: $('startOver'),
  continueOrganize: $('continueOrganize'),
  continueSplit: $('continueSplit'),
  clearAll: $('clearAll'),
};
const pageBody = el.dropzone.closest('body');
const state = {
  items: [],
  errors: [],
  result: null,
  busy: false,
  nextId: 1,
  generation: 0,
  reserved: 0,
};

const showSelected = bindFilePicker(el.fileInput, el.dropzone, addFiles, {
  blocked: () => state.busy,
  limits: t(
    `PDF. От 2 до ${MAX_PDF_FILES} файлов, ${MAX_PDF_BYTES / 1024 ** 2} МиБ суммарно и до ${MAX_PDF_PAGES} страниц.`,
    `PDF. From 2 to ${MAX_PDF_FILES} files, ${MAX_PDF_BYTES / 1024 ** 2} MiB in total and up to ${MAX_PDF_PAGES} pages.`,
  ),
});

init();

function init() {
  el.mergeBtn.addEventListener('click', startMerge);
  el.downloadBtn.addEventListener('click', () => {
    if (state.result) downloadPdfBytes(state.result.bytes, state.result.filename);
  });
  el.clearAll.addEventListener('click', () => {
    clearAll();
    el.fileInput.focus();
  });
  el.startOver.addEventListener('click', startOver);

  bindOutputAction(el.continueOrganize, getOutputs, showProcessError);
  bindOutputAction(el.continueSplit, getOutputs, showProcessError);
  registerDestination(pageBody, {
    hasInputs: () => state.items.length > 0,
    busy: () => state.busy,
    report: (text) => setStatus(el.fileStatus, text, 'is-error'),
    acceptInputs: (files, { mode }) => addFiles(files, { replace: mode === 'replace' }),
  });
  registerResultAction(getOutputs, {
    rename([filename]) { state.result.filename = filename; updateResult(); },
  });
  initLanguage();
  render();
}

function getOutputs() {
  return state.result ? [{
    blob: state.result.blob,
    filename: state.result.filename,
    kind: 'pdf',
    mime: 'application/pdf',
    metadata: { pageCount: state.result.pageCount },
  }] : [];
}

function showProcessError(text) {
  el.processError.textContent = text;
  el.processError.hidden = false;
}

function clearProcessError() {
  el.processError.textContent = '';
  el.processError.hidden = true;
}

function setErrors(errors) {
  state.errors = errors;
  renderErrors();
}

function renderErrors() {
  el.fileErrors.replaceChildren();
  if (!state.errors.length) {
    el.fileErrors.hidden = true;
    return;
  }
  for (const message of state.errors) {
    const item = document.createElement('li');
    item.textContent = message;
    el.fileErrors.append(item);
  }
  el.fileErrors.hidden = false;
}

function totalPages(items = state.items) {
  return items.reduce((sum, item) => sum + item.pageCount, 0);
}

function totalBytes(items = state.items) {
  return items.reduce((sum, item) => sum + item.sizeBytes, 0);
}

async function addFiles(files, { replace = false } = {}) {
  if (state.busy) return;
  const generation = state.generation;
  const room = MAX_PDF_FILES - (replace ? 0 : state.items.length) - state.reserved;
  if (room <= 0) {
    setErrors([t(
      `Уже добавлено ${MAX_PDF_FILES} PDF — это предел. Уберите часть файлов.`,
      `There are already ${MAX_PDF_FILES} PDFs, which is the limit. Remove some files.`,
    )]);
    return;
  }
  const accepted = files.slice(0, room);
  const errors = [];
  if (files.length > accepted.length) {
    errors.push(t(
      `Добавлено только ${accepted.length}: всего можно ${MAX_PDF_FILES} PDF.`,
      `Only ${accepted.length} added: the limit is ${MAX_PDF_FILES} PDFs.`,
    ));
  }
  state.reserved += accepted.length;
  state.errors = [];
  clearProcessError();
  renderErrors();
  setStatus(el.fileStatus, t('Проверяем PDF…', 'Checking PDFs…'));

  const added = [];
  let bytes = replace ? 0 : totalBytes();
  let pages = replace ? 0 : totalPages();
  try {
    for (const file of accepted) {
      if (generation !== state.generation) return;
      try {
        if (file.size > MAX_PDF_BYTES) throw new PdfToolError('size');
        if (bytes + file.size > MAX_PDF_BYTES) throw new PdfToolError('total-size');
        const info = await inspectPdf(file);
        if (pages + info.pageCount > MAX_PDF_PAGES) throw new PdfToolError('pages');
        added.push({
          id: state.nextId,
          name: file.name || t('документ.pdf', 'document.pdf'),
          file,
          sizeBytes: file.size,
          pageCount: info.pageCount,
          title: info.title,
        });
        state.nextId += 1;
        bytes += file.size;
        pages += info.pageCount;
      } catch (error) {
        errors.push(`${file.name}: ${pdfErrorMessage(error, IS_EN)}.`);
      }
    }
    if (generation !== state.generation) return;
    if (added.length) {
      if (replace) state.items = [];
      state.items.push(...added);
      invalidateResult();
    }
    setErrors(errors);
    render();
    setStatus(el.fileStatus, '');
  } finally {
    if (generation === state.generation) {
      state.reserved = Math.max(0, state.reserved - accepted.length);
      render();
    }
  }
}

function render() {
  showSelected(state.items.length > 0);
  el.queue.replaceChildren();
  for (const [index, item] of state.items.entries()) {
    const row = document.createElement('div');
    row.className = 'queue-item pdf-file-row';
    row.dataset.id = String(item.id);
    const thumb = document.createElement('span');
    thumb.className = 'pdf-file-row__icon';
    thumb.setAttribute('aria-hidden', 'true');
    thumb.append(makeIcon('catalog-icon-photo-pdf'));
    const text = document.createElement('div');
    text.className = 'queue-item__text';
    const name = document.createElement('strong');
    name.textContent = item.name;
    name.title = item.name;
    const meta = document.createElement('span');
    meta.textContent = t(
      `${item.pageCount} ${plural(item.pageCount, 'страница', 'страницы', 'страниц')} · ${formatPdfBytes(item.sizeBytes, false)}`,
      `${item.pageCount} ${item.pageCount === 1 ? 'page' : 'pages'} · ${formatPdfBytes(item.sizeBytes, true)}`,
    );
    text.append(name, meta);
    const actions = document.createElement('div');
    actions.className = 'queue-item__actions';
    const action = (icon, label, disabled, handler) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'icon-button';
      button.dataset.tip = label;
      button.setAttribute('aria-label', label);
      button.disabled = disabled;
      button.append(makeIcon(icon));
      button.addEventListener('click', handler);
      return button;
    };
    actions.append(
      action('icon-arrow-up', t('Выше', 'Move up'), index === 0 || state.busy, () => move(item.id, -1)),
      action('icon-arrow-down', t('Ниже', 'Move down'), index === state.items.length - 1 || state.busy, () => move(item.id, 1)),
      action('icon-trash', t(`Удалить ${item.name}`, `Remove ${item.name}`), state.busy, () => remove(item.id)),
    );
    row.append(thumb, text, actions);
    el.queue.append(row);
  }

  setToolState(el.dropzone, {
    hasFile: state.items.length > 0,
    processing: state.busy,
    success: Boolean(state.result),
    error: state.errors.length > 0 || !el.processError.hidden,
  });
  el.mergeBtn.disabled = state.items.length < 2 || state.busy || state.reserved > 0;
  el.mergeBtn.hidden = state.busy || Boolean(state.result);
  el.clearAll.disabled = state.busy;
  updateResult();
}

function move(id, delta) {
  const index = state.items.findIndex((item) => item.id === id);
  const next = index + delta;
  if (index < 0 || next < 0 || next >= state.items.length) return;
  const [item] = state.items.splice(index, 1);
  state.items.splice(next, 0, item);
  invalidateResult();
  render();
  el.queue.querySelector(`.queue-item[data-id="${id}"] button`)?.focus();
}

function remove(id) {
  state.items = state.items.filter((item) => item.id !== id);
  state.errors = [];
  invalidateResult();
  render();
  renderErrors();
}

function invalidateResult() {
  state.result = null;
  clearProcessError();
  setStatus(el.processStatus, '');
  updateResult();
}

function updateResult() {
  const result = state.result;
  const hasResult = Boolean(result);
  pageBody.dataset.pdfResult = String(hasResult);
  el.resultEmpty.hidden = hasResult;
  el.resultBody.hidden = !hasResult;
  if (el.actionBar) el.actionBar.hidden = !hasResult;
  el.downloadBtn.hidden = !hasResult;
  if (el.startOver) el.startOver.hidden = !hasResult;
  el.resultBadge.textContent = hasResult
    ? t('Готово', 'Ready')
    : state.busy
      ? t('Обрабатываем', 'Processing')
      : t('Локально', 'Local');
  if (!result) {
    if (el.barSummary) el.barSummary.textContent = '';
    return;
  }
  const meta = t(
    `${result.pageCount} ${plural(result.pageCount, 'страница', 'страницы', 'страниц')} · ${formatPdfBytes(result.sizeBytes, false)}`,
    `${result.pageCount} ${result.pageCount === 1 ? 'page' : 'pages'} · ${formatPdfBytes(result.sizeBytes, true)}`,
  );
  el.resultName.textContent = result.filename;
  el.resultMeta.textContent = meta;
  if (el.barSummary) el.barSummary.textContent = meta;
  el.continueOrganize.hidden = !hasResult;
  el.continueSplit.hidden = !hasResult;
}

function startOver() {
  clearAll();
  const scrollRoot = document.querySelector('.page-scroll');
  if (scrollRoot) scrollRoot.scrollTo({ top: 0 });
  else window.scrollTo({ top: 0 });
  el.fileInput.focus({ preventScroll: true });
}

async function startMerge() {
  if (state.busy || state.items.length < 2) return;
  state.busy = true;
  state.result = null;
  clearProcessError();
  setStatus(el.processStatus, t('Объединяем страницы…', 'Merging pages…'));
  render();
  try {
    const result = await runPdfOperation('merge', async () => {
      const entries = await Promise.all(state.items.map(async (item) => ({
        bytes: new Uint8Array(await item.file.arrayBuffer()),
        name: item.name,
        size: item.file.size,
      })));
      return runPdfWorkerTask('merge', { entries }, {
        onProgress: ({ item, items, pages }) => setStatus(
          el.processStatus,
          t(`Файл ${item} из ${items}, страниц: ${pages}`, `File ${item} of ${items}, pages: ${pages}`),
        ),
      });
    });
    const check = await inspectPdf(result.bytes);
    if (check.pageCount !== result.pageCount) throw new PdfToolError('broken');
    const base = state.items.length === 1 ? state.items[0].name : t('obedinennyy-dokument.pdf', 'merged-document.pdf');
    state.result = {
      bytes: result.bytes,
      blob: new Blob([result.bytes], { type: 'application/pdf' }),
      filename: pdfDownloadName(base),
      pageCount: result.pageCount,
      sizeBytes: result.bytes.byteLength,
    };
    setStatus(el.processStatus, '');
  } catch (error) {
    state.result = null;
    setStatus(el.processStatus, '');
    showProcessError(pdfErrorMessage(error, IS_EN));
  } finally {
    state.busy = false;
    render();
  }
}

function clearAll() {
  state.generation += 1;
  state.reserved = 0;
  state.items = [];
  state.errors = [];
  state.result = null;
  state.busy = false;
  el.fileInput.value = '';
  setStatus(el.fileStatus, '');
  clearProcessError();
  setStatus(el.processStatus, '');
  renderErrors();
  render();
}

}
