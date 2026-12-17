import { bindQuickSettings } from '../shared/quick-settings.js';
import { initLanguage } from '../shared/lang.js';
import { makeIcon } from '../shared/icons.js';
import { isActiveView } from '../shared/nav-guard.js';
import { bindFilePicker, setToolState } from '../shared/tool-ui.js';
import { registerDestination, bindOutputAction } from '../shared/handoff.js';
import { registerResultAction } from '../shared/files-action.js';
import {
  MAX_PDF_BYTES,
  MAX_PDF_PAGES,
  PdfToolError,
  inspectPdf,
} from '../shared/pdf-tools.js';
import { runPdfOperation } from '../shared/pdf-worker.js';
import {
  expandPageSelection,
  pdfImageName,
  renderPdfPages,
} from '../shared/pdf-to-image.js';
import { formatPdfBytes, pdfErrorMessage, plural, setStatus } from '../shared/pdf-ui.js';
import { buildBlobZip } from '../shared/zip.js';
import { triggerDownload } from '../shared/image-tools.js';

if (isActiveView(import.meta.url)) {
  bindQuickSettings(document.body);

const IS_EN = String(document.documentElement.lang || 'ru').toLowerCase().startsWith('en');
const t = (ru, en) => (IS_EN ? en : ru);
const $ = (id) => document.getElementById(id);

const el = {
  fileInput: $('fileInput'),
  dropzone: $('dropzone'),
  clearAll: $('clearAll'),
  fileStatus: $('fileStatus'),
  fileErrors: $('fileErrors'),
  pageModes: document.querySelectorAll('input[name="pageMode"]'),
  rangeField: $('rangeField'),
  ranges: $('ranges'),
  rangesError: $('rangesError'),
  formats: document.querySelectorAll('input[name="imageFormat"]'),
  qualityField: $('qualityField'),
  quality: $('quality'),
  qualityError: $('qualityError'),
  renderMode: $('renderMode'),
  renderBtn: $('renderBtn'),
  progress: $('progress'),
  processStatus: $('processStatus'),
  processError: $('processError'),
  resultEmpty: $('resultEmpty'),
  resultBody: $('resultBody'),
  resultBadge: $('resultBadge'),
  resultName: $('resultName'),
  resultMeta: $('resultMeta'),
  resultList: $('resultList'),
  downloadBtn: $('downloadBtn'),
  zipBtn: $('zipBtn'),
  zipLabel: $('zipLabel'),
  continueConvert: $('continueConvert'),
  continueResize: $('continueResize'),
  continueCompress: $('continueCompress'),
  continuePdf: $('continuePdf'),
};
const pageBody = el.dropzone.closest('body');
const state = {
  file: null,
  info: null,
  result: null,
  busy: false,
  generation: 0,
  controller: null,
  zipRun: null,
};

const showSelected = bindFilePicker(el.fileInput, el.dropzone, addFile, {
  blocked: () => state.busy,
  limits: t(
    `Один PDF до ${MAX_PDF_BYTES / 1024 ** 2} МиБ и ${MAX_PDF_PAGES} страниц.`,
    `One PDF up to ${MAX_PDF_BYTES / 1024 ** 2} MiB and ${MAX_PDF_PAGES} pages.`,
  ),
});

init();

function init() {
  el.clearAll.addEventListener('click', () => {
    clearAll();
    el.fileInput.focus();
  });
  el.pageModes.forEach((input) => input.addEventListener('change', () => {
    el.rangeField.hidden = pageMode() !== 'ranges';
    invalidateResult();
  }));
  el.ranges.addEventListener('input', invalidateResult);
  el.formats.forEach((input) => input.addEventListener('change', () => {
    el.qualityField.hidden = format() !== 'jpeg';
    invalidateResult();
  }));
  el.quality.addEventListener('input', invalidateResult);
  el.renderMode.addEventListener('change', invalidateResult);
  el.renderBtn.addEventListener('click', startRender);
  el.downloadBtn.addEventListener('click', () => {
    if (state.result?.images.length) {
      const first = state.result.images[0];
      triggerDownload(first.blob, first.filename);
    }
  });
  el.zipBtn.addEventListener('click', downloadZip);
  bindOutputAction(el.continueConvert, getOutputs, showProcessError);
  bindOutputAction(el.continueResize, getOutputs, showProcessError);
  bindOutputAction(el.continueCompress, getOutputs, showProcessError);
  bindOutputAction(el.continuePdf, getOutputs, showProcessError);
  registerDestination(pageBody, {
    hasInputs: () => Boolean(state.file),
    busy: () => state.busy,
    canAdd: false,
    report: (text) => setStatus(el.fileStatus, text, 'is-error'),
    acceptInputs: (files) => addFile(files, { replace: true }),
  });
  registerResultAction(getOutputs, {
    names() {
      const names = getOutputs().map(item => item.filename);
      if (names.length > 1) names.push(state.result.zipName);
      return names;
    },
    rename(names) {
      const { images } = state.result;
      images.forEach((image, i) => { image.filename = names[i]; });
      if (images.length > 1) state.result.zipName = names.at(-1);
      render();
    },
  });
  initLanguage();
  render();
}

function getOutputs() {
  if (!state.result) return [];
  return state.result.images.map((image) => ({
    blob: image.blob,
    filename: image.filename,
    kind: 'image',
    mime: image.blob.type,
    metadata: { width: image.width, height: image.height },
  }));
}

function showProcessError(text) {
  el.processError.textContent = text;
  el.processError.hidden = false;
}

function clearProcessError() {
  el.processError.textContent = '';
  el.processError.hidden = true;
}

function pageMode() {
  for (const input of el.pageModes) if (input.checked) return input.value;
  return 'all';
}

function format() {
  for (const input of el.formats) if (input.checked) return input.value;
  return 'jpeg';
}

function validate() {
  el.rangesError.textContent = '';
  el.rangesError.hidden = true;
  el.qualityError.textContent = '';
  el.qualityError.hidden = true;
  if (!state.info) return false;
  if (pageMode() === 'ranges') {
    try {
      expandPageSelection(el.ranges.value, state.info.pageCount);
    } catch (error) {
      el.rangesError.textContent = pdfErrorMessage(error, IS_EN);
      el.rangesError.hidden = false;
      return false;
    }
  }
  if (format() === 'jpeg') {
    const quality = Number(String(el.quality.value).replace(',', '.'));
    if (!Number.isInteger(quality) || quality < 30 || quality > 100) {
      el.qualityError.textContent = t('Введите целое число от 30 до 100.', 'Enter a whole number from 30 to 100.');
      el.qualityError.hidden = false;
      return false;
    }
  }
  return true;
}

async function addFile(files, { replace = false } = {}) {
  if (state.busy) return;
  const file = files[0];
  if (!file) return;
  if (!replace && state.file) {
    setStatus(el.fileStatus, t('Сначала начните заново, чтобы выбрать другой PDF.', 'Start over to choose another PDF.'), 'is-error');
    return;
  }
  const generation = state.generation;
  setStatus(el.fileStatus, t('Проверяем PDF…', 'Checking PDF…'));
  el.fileErrors.replaceChildren();
  el.fileErrors.hidden = true;
  try {
    if (file.size > MAX_PDF_BYTES) throw new PdfToolError('size');
    const info = await inspectPdf(file);
    if (generation !== state.generation) return;
    if (info.pageCount > MAX_PDF_PAGES) throw new PdfToolError('pages');
    state.file = file;
    state.info = info;
    invalidateResult();
    setStatus(el.fileStatus, t(
      `Открыт PDF: ${file.name} · ${plural(info.pageCount, 'страница', 'страницы', 'страниц')}.`,
      `PDF opened: ${file.name} · ${info.pageCount === 1 ? 'page' : 'pages'}.`,
    ), 'is-success');
    render();
  } catch (error) {
    if (generation !== state.generation) return;
    setStatus(el.fileStatus, '');
    const item = document.createElement('li');
    item.textContent = `${file.name}: ${pdfErrorMessage(error, IS_EN)}.`;
    el.fileErrors.append(item);
    el.fileErrors.hidden = false;
    render();
  }
}

function invalidateResult() {
  state.result = null;
  state.zipRun = null;
  clearProcessError();
  setStatus(el.processStatus, '');
  render();
}

function render() {
  showSelected(Boolean(state.file));
  const valid = state.file ? validate() : false;
  el.renderBtn.disabled = !valid || state.busy;
  el.renderBtn.hidden = state.busy;
  el.renderBtn.classList.toggle('button--primary', !state.result);
  el.renderBtn.classList.toggle('button--ghost', Boolean(state.result));
  el.renderBtn.textContent = state.result
    ? t('Обработать снова', 'Render again')
    : t('Сделать картинки', 'Create images');
  el.progress.hidden = !state.busy;
  el.resultEmpty.hidden = Boolean(state.result);
  el.resultBody.hidden = !state.result;
  el.resultBadge.textContent = state.busy
    ? t('Обрабатываем', 'Processing')
    : state.result
      ? t('Готово', 'Ready')
      : t('Локально', 'Local');
  setToolState(el.dropzone, {
    hasFile: Boolean(state.file),
    processing: state.busy,
    success: Boolean(state.result),
    error: !el.fileErrors.hidden || !el.processError.hidden,
  });
  if (!state.result) {
    el.resultList.replaceChildren();
    return;
  }
  const { images } = state.result;
  el.resultName.textContent = images.length === 1
    ? images[0].filename
    : t(`Картинки из PDF: ${images.length}`, `Images from PDF: ${images.length}`);
  const bytes = images.reduce((sum, image) => sum + image.blob.size, 0);
  el.resultMeta.textContent = t(
    `${images.length} ${images.length === 1 ? 'страница' : 'страниц'} · ${formatPdfBytes(bytes, false)}`,
    `${images.length} ${images.length === 1 ? 'page' : 'pages'} · ${formatPdfBytes(bytes, true)}`,
  );
  el.resultList.replaceChildren();
  for (const image of images) {
    const row = document.createElement('div');
    row.className = 'batch-row';
    const thumb = document.createElement('div');
    thumb.className = 'batch-row__thumb';
    const img = document.createElement('img');
    if (!image.url) {
      image.url = URL.createObjectURL(image.blob);
      state.objectUrls ||= [];
      state.objectUrls.push(image.url);
    }
    img.src = image.url;
    img.alt = '';
    thumb.append(img);
    const main = document.createElement('div');
    main.className = 'batch-row__main';
    const name = document.createElement('strong');
    name.textContent = image.filename;
    main.append(name);
    const meta = document.createElement('div');
    meta.className = 'batch-row__weights';
    meta.textContent = `${image.width} × ${image.height} px · ${formatPdfBytes(image.blob.size, IS_EN)}`;
    main.append(meta);
    const actions = document.createElement('div');
    actions.className = 'batch-row__actions';
    const download = document.createElement('button');
    download.type = 'button';
    download.className = 'small-download';
    download.dataset.tip = t('Скачать', 'Download');
    download.setAttribute('aria-label', t(`Скачать страницу ${image.page}`, `Download page ${image.page}`));
    download.append(makeIcon('icon-download'));
    download.addEventListener('click', () => triggerDownload(image.blob, image.filename));
    actions.append(download);
    row.append(thumb, main, actions);
    el.resultList.append(row);
  }
  el.downloadBtn.hidden = images.length !== 1;
  el.zipBtn.hidden = images.length < 2;
  el.zipBtn.disabled = !images.length || Boolean(state.zipRun);
  el.zipLabel.textContent = state.zipRun
    ? t('Готовим ZIP…', 'Preparing ZIP…')
    : t(`Скачать ZIP (${images.length})`, `Download ZIP (${images.length})`);
  for (const link of [el.continueConvert, el.continueResize, el.continueCompress, el.continuePdf]) {
    link.hidden = !images.length || state.busy;
  }
}

async function startRender() {
  if (state.busy || !state.file || !validate()) return;
  const pages = expandPageSelection(
    el.ranges.value,
    state.info.pageCount,
    { all: pageMode() === 'all' },
  );
  state.busy = true;
  state.result = null;
  state.controller = new AbortController();
  clearProcessError();
  setStatus(el.processStatus, t('Рендерим страницы…', 'Rendering pages…'));
  el.progress.max = pages.length;
  el.progress.value = 0;
  render();
  try {
    const result = await runPdfOperation('pdf-to-image', () => renderPdfPages(
      state.file,
      pages,
      {
        format: format(),
        quality: Number(String(el.quality.value).replace(',', '.')) / 100,
        mode: el.renderMode.value,
        signal: state.controller.signal,
        onProgress: (done, total) => {
          el.progress.value = done;
          setStatus(el.processStatus, t(`Страница ${done} из ${total}…`, `Page ${done} of ${total}…`));
        },
      },
    ));
    if (!result.images.length) throw new Error('empty');
    state.result = {
      images: result.images.map(image => ({
        ...image, filename: pdfImageName(state.file.name, image.page, format(), state.info.pageCount),
      })),
      zipName: t('miniServices-stranicy-pdf.zip', 'miniServices-pdf-pages.zip'),
    };
    const failed = result.errors.length
      ? t(` Не удалось отрендерить страниц: ${result.errors.length}.`, ` Pages that failed: ${result.errors.length}.`)
      : '';
    setStatus(el.processStatus, t(
      `Готово. Картинок: ${result.images.length}.${failed}`,
      `Ready. Images: ${result.images.length}.${failed}`,
    ), 'is-success');
  } catch (error) {
    state.result = null;
    setStatus(el.processStatus, '');
    showProcessError(pdfErrorMessage(error, IS_EN));
  } finally {
    state.busy = false;
    state.controller = null;
    render();
  }
}

async function downloadZip() {
  if (state.zipRun || !state.result) return;
  const { images } = state.result;
  const run = {};
  state.zipRun = run;
  render();
  try {
    const archive = await buildBlobZip(images.map((image) => ({
      name: image.filename,
      blob: image.blob,
    })));
    if (state.zipRun !== run) return;
    triggerDownload(archive, state.result.zipName);
  } catch {
    showProcessError(t('Не удалось собрать ZIP. Скачайте страницы по одной.', 'The ZIP could not be built. Download pages one by one.'));
  } finally {
    if (state.zipRun === run) {
      state.zipRun = null;
      render();
    }
  }
}

function clearAll() {
  state.generation += 1;
  state.controller?.abort();
  state.controller = null;
  for (const url of state.objectUrls || []) URL.revokeObjectURL(url);
  state.objectUrls = [];
  state.file = null;
  state.info = null;
  state.result = null;
  state.busy = false;
  state.zipRun = null;
  el.fileInput.value = '';
  el.fileErrors.replaceChildren();
  el.fileErrors.hidden = true;
  el.ranges.value = '';
  el.rangesError.hidden = true;
  setStatus(el.fileStatus, '');
  setStatus(el.processStatus, '');
  clearProcessError();
  render();
}

}
