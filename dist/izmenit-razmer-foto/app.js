import { initLanguage } from '../shared/lang.js';
import { makeIcon } from '../shared/icons.js';
import { isActiveView } from '../shared/nav-guard.js';
import { bindFilePicker, photoQueueRow, setToolState } from '../shared/tool-ui.js';
import { registerDestination, bindOutputAction } from '../shared/handoff.js';
import { registerImageResults } from '../shared/files-action.js';
import {
  MAX_FILES,
  ImageToolError,
  computeResizeSize,
  extensionForType,
  formatFileSize,
  mimeForFormat,
  resizeImageBlob,
  sanitizeFileBase,
  supportsWebpEncoding,
  triggerDownload,
} from '../shared/image-tools.js';
import {
  imageErrorMessage,
  photoDetail,
  readPhotoFiles,
} from '../shared/image-batch-ui.js';
import { buildBlobZip } from '../shared/zip.js';

if (isActiveView(import.meta.url)) {

const IS_EN = String(document.documentElement.lang || 'ru').toLowerCase().startsWith('en');
const t = (ru, en) => (IS_EN ? en : ru);
const $ = (id) => document.getElementById(id);

const el = {
  fileInput: $('fileInput'),
  dropzone: $('dropzone'),
  clearAll: $('clearAll'),
  fileStatus: $('fileStatus'),
  fileErrors: $('fileErrors'),
  queue: $('queue'),
  modeInputs: document.querySelectorAll('input[name="resizeMode"]'),
  longSideField: $('longSideField'),
  longSide: $('longSide'),
  longSideError: $('longSideError'),
  exactFields: $('exactFields'),
  targetWidth: $('targetWidth'),
  targetHeight: $('targetHeight'),
  exactError: $('exactError'),
  lockAspect: $('lockAspect'),
  allowUpscale: $('allowUpscale'),
  presets: document.querySelectorAll('[data-resize-preset]'),
  resizeNotice: $('resizeNotice'),
  resizeBtn: $('resizeBtn'),
  progress: $('resizeProgress'),
  processStatus: $('processStatus'),
  processError: $('processError'),
  resultEmpty: $('resultEmpty'),
  resultBody: $('resultBody'),
  resultBadge: $('resultBadge'),
  resultName: $('resultName'),
  resultMeta: $('resultMeta'),
  downloadBtn: $('downloadBtn'),
  zipBtn: $('zipBtn'),
  zipLabel: $('zipLabel'),
  resultList: $('resultList'),
  continueConvert: $('continueConvert'),
  continueCompress: $('continueCompress'),
  continuePdf: $('continuePdf'),
};
const pageBody = el.dropzone.closest('body');
const state = {
  items: [],
  results: new Map(),
  errors: [],
  busy: null,
  token: 0,
  generation: 0,
  nextId: 1,
  reserved: 0,
  zipRun: null,
};

const showSelected = bindFilePicker(el.fileInput, el.dropzone, addFiles, {
  blocked: () => Boolean(state.busy),
  limits: t(
    `JPG, PNG или WebP. До ${MAX_FILES} фото, каждое до 25 МиБ и 40 Мп.`,
    `JPG, PNG or WebP. Up to ${MAX_FILES} photos, each up to 25 MiB and 40 MP.`,
  ),
});

const zipName = registerImageResults(getOutputs, state, renderResults,
  t('miniServices-izmenennye-razmery.zip', 'miniServices-resized-photos.zip'));
init();

function init() {
  bindOutputAction(el.continueConvert, getOutputs, showProcessError);
  bindOutputAction(el.continueCompress, getOutputs, showProcessError);
  bindOutputAction(el.continuePdf, getOutputs, showProcessError);
  registerDestination(pageBody, {
    hasInputs: () => state.items.length > 0,
    busy: () => Boolean(state.busy),
    report: (text) => setStatus(el.fileStatus, text, 'is-error'),
    acceptInputs: (files, { mode }) => addFiles(files, { replace: mode === 'replace' }),
  });
  initLanguage();
  el.clearAll.addEventListener('click', () => {
    clearAll();
    el.fileInput.focus();
  });
  el.queue.addEventListener('click', onQueueAction);
  el.resultList.addEventListener('click', onResultAction);
  el.resizeBtn.addEventListener('click', () => {
    if (!state.busy && state.items.length && validate()) {
      state.results.clear();
      state.zipRun = null;
      processAll(++state.token);
    }
  });
  el.modeInputs.forEach((input) => input.addEventListener('change', () => {
    el.longSideField.hidden = mode() !== 'long-side';
    el.exactFields.hidden = mode() !== 'exact';
    markReady();
  }));
  el.longSide.addEventListener('input', markReady);
  el.targetWidth.addEventListener('input', markReady);
  el.targetHeight.addEventListener('input', markReady);
  el.lockAspect.addEventListener('change', markReady);
  el.allowUpscale.addEventListener('change', markReady);
  el.presets.forEach((button) => button.addEventListener('click', () => {
    el.longSide.value = button.dataset.resizePreset;
    el.modeInputs.forEach((input) => { input.checked = input.value === 'long-side'; });
    el.longSideField.hidden = false;
    el.exactFields.hidden = true;
    markReady();
  }));
  el.downloadBtn.addEventListener('click', () => {
    const result = [...state.results.values()].find((item) => item.status === 'ok');
    if (result) triggerDownload(result.finalBlob, result.finalName);
  });
  el.zipBtn.addEventListener('click', downloadZip);
  render();
}

function getOutputs() {
  return state.items
    .map((item) => state.results.get(item.id))
    .filter((result) => result?.status === 'ok')
    .map((result) => ({
      blob: result.finalBlob,
      filename: result.finalName,
      kind: 'image',
      mime: result.finalBlob.type,
      metadata: { width: result.widthPx, height: result.heightPx },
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

function setStatus(element, message, kind = '') {
  element.textContent = message;
  element.classList.toggle('is-success', kind === 'is-success');
  element.classList.toggle('is-error', kind === 'is-error');
}

function mode() {
  for (const input of el.modeInputs) if (input.checked) return input.value;
  return 'long-side';
}

function numberFrom(element) {
  const raw = String(element.value).trim().replace(',', '.');
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function readSettings() {
  return {
    mode: mode(),
    longSide: numberFrom(el.longSide),
    width: numberFrom(el.targetWidth),
    height: numberFrom(el.targetHeight),
    lockAspect: el.lockAspect.checked,
    allowUpscale: el.allowUpscale.checked,
  };
}

function markReady() {
  state.token += 1;
  state.busy = null;
  state.results.clear();
  state.zipRun = null;
  clearProcessError();
  setStatus(el.processStatus, '');
  render();
  if (state.items.length) validate();
}

function validate(settings = readSettings()) {
  el.longSideError.textContent = '';
  el.longSideError.hidden = true;
  el.longSide.removeAttribute('aria-invalid');
  el.exactError.textContent = '';
  el.exactError.hidden = true;
  let valid = true;
  if (settings.mode === 'long-side') {
    if (!Number.isInteger(settings.longSide) || settings.longSide < 64 || settings.longSide > 12_000) {
      el.longSideError.textContent = t(
        'Введите целое число от 64 до 12 000 px.',
        'Enter a whole number from 64 to 12,000 px.',
      );
      el.longSideError.hidden = false;
      el.longSide.setAttribute('aria-invalid', 'true');
      valid = false;
    }
  } else {
    const widthOk = settings.width === null || (Number.isInteger(settings.width) && settings.width >= 16 && settings.width <= 12_000);
    const heightOk = settings.height === null || (Number.isInteger(settings.height) && settings.height >= 16 && settings.height <= 12_000);
    if (!widthOk || !heightOk ||
        (settings.lockAspect && settings.width === null && settings.height === null) ||
        (!settings.lockAspect && (settings.width === null || settings.height === null))) {
      el.exactError.textContent = settings.lockAspect
        ? t('Укажите ширину или высоту от 16 до 12 000 px.', 'Enter a width or height from 16 to 12,000 px.')
        : t('Укажите ширину и высоту от 16 до 12 000 px.', 'Enter both width and height from 16 to 12,000 px.');
      el.exactError.hidden = false;
      valid = false;
    }
  }
  const downscaleOnly = !settings.allowUpscale;
  el.resizeNotice.textContent = downscaleOnly
    ? t('Фото меньше заданного размера не увеличиваются.', 'Photos smaller than the target are not upscaled.')
    : t('Увеличение включено: маленькие фото будут растянуты.', 'Upscaling is on: small photos will be stretched.');
  el.resizeNotice.hidden = false;
  return valid;
}

async function addFiles(files, { replace = false } = {}) {
  if (state.busy) return;
  const generation = state.generation;
  const room = MAX_FILES - (replace ? 0 : state.items.length) - state.reserved;
  if (room <= 0) {
    state.errors = [t(
      `Уже добавлено ${MAX_FILES} файлов — это предел. Удалите часть файлов.`,
      `There are already ${MAX_FILES} files, which is the limit. Remove some files.`,
    )];
    renderErrors();
    render();
    return;
  }
  state.reserved += Math.min(room, files.length);
  state.errors = [];
  clearProcessError();
  setStatus(el.fileStatus, t('Читаем файлы…', 'Reading files…'));
  try {
    const read = await readPhotoFiles(files, {
      currentCount: replace ? 0 : state.items.length,
      maxFiles: MAX_FILES,
      isCurrent: () => generation === state.generation,
      en: IS_EN,
      onProgress: (done, total) => setStatus(el.fileStatus,
        t(`Читаем файлы: ${done} из ${total}…`, `Reading files: ${done} of ${total}…`)),
    });
    if (generation !== state.generation) return;
    if (read.limitReached) {
      state.errors = [t(
        `Уже добавлено ${MAX_FILES} файлов — это предел. Удалите часть файлов.`,
        `There are already ${MAX_FILES} files, which is the limit. Remove some files.`,
      )];
    } else {
      state.errors = read.errors;
      if (read.skipped) {
        state.errors.push(t(
          `Добавлено только ${read.accepted}: всего можно ${MAX_FILES} файлов.`,
          `Only ${read.accepted} added: the limit is ${MAX_FILES} files.`,
        ));
      }
      if (read.added.length) {
        if (replace) state.items = [];
        for (const item of read.added) {
          item.id = state.nextId;
          state.nextId += 1;
          state.items.push(item);
        }
        invalidateResults();
      }
      setStatus(el.fileStatus, state.items.length
        ? t(`Файлов в списке: ${state.items.length}.`, `Files in the list: ${state.items.length}.`)
        : '', state.items.length ? 'is-success' : '');
    }
    renderErrors();
    render();
  } finally {
    if (generation === state.generation) {
      state.reserved = Math.max(0, state.reserved - Math.min(room, files.length));
      render();
    }
  }
}

function invalidateResults() {
  state.token += 1;
  state.busy = null;
  state.results.clear();
  state.zipRun = null;
  clearProcessError();
  setStatus(el.processStatus, '');
}

function render() {
  showSelected(state.items.length > 0);
  renderQueue();
  renderResults();
  const disabled = !state.items.length || Boolean(state.busy || state.reserved) || !validate(readSettings());
  el.resizeBtn.disabled = disabled;
  el.resizeBtn.hidden = Boolean(state.busy);
  el.progress.hidden = !state.busy;
  el.progress.max = state.items.length || 1;
  el.progress.value = [...state.results.values()].length;
  setToolState(el.dropzone, {
    hasFile: state.items.length > 0,
    processing: Boolean(state.busy),
    success: [...state.results.values()].some((r) => r.status === 'ok'),
    partial: [...state.results.values()].some((r) => r.status === 'ok') &&
      [...state.results.values()].some((r) => r.status === 'error'),
    error: state.errors.length > 0 || !el.processError.hidden,
  });
  const settings = readSettings();
  const summary = el.longSide.closest('details').querySelector('.advanced__value');
  const customSide = Number.isFinite(settings.longSide) &&
    !Array.from(el.presets).some(p => Number(p.dataset.resizePreset) === settings.longSide);
  summary.textContent = settings.mode === 'exact'
    ? `${settings.width || '…'} × ${settings.height || '…'} px`
    : (customSide ? `${settings.longSide} px` : '');
  el.lockAspect.closest('label').hidden = settings.mode !== 'exact';
  for (const preset of el.presets) {
    preset.setAttribute('aria-pressed', String(
      settings.mode === 'long-side' && Number(preset.dataset.resizePreset) === settings.longSide,
    ));
  }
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

function renderQueue() {
  el.queue.replaceChildren();
  state.items.forEach((item) => {
    const { row, actions } = photoQueueRow(item, photoDetail(item, IS_EN));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'icon-button icon-button--danger';
    remove.dataset.action = 'remove';
    remove.dataset.id = String(item.id);
    remove.dataset.tip = t('Удалить', 'Remove');
    remove.setAttribute('aria-label', t(`Удалить файл: ${item.name}`, `Remove file: ${item.name}`));
    remove.append(makeIcon('icon-trash'));
    actions.append(remove);
    el.queue.append(row);
  });
}

function onQueueAction(event) {
  const button = event.target.closest('button[data-action="remove"]');
  if (!button || state.busy) return;
  const id = Number(button.dataset.id);
  state.items = state.items.filter((item) => item.id !== id);
  invalidateResults();
  render();
}

function renderResults() {
  el.resultList.replaceChildren();
  const successful = state.items
    .map((item) => state.results.get(item.id))
    .filter((result) => result?.status === 'ok');
  el.resultEmpty.hidden = state.items.length > 0;
  el.resultBody.hidden = !state.busy && state.results.size === 0;
  el.resultList.hidden = state.items.length === 0;
  el.resultBadge.textContent = state.busy
    ? t('Обрабатываем', 'Processing')
    : successful.length
      ? t('Готово', 'Ready')
      : t('Локально', 'Local');
  el.resultName.textContent = !successful.length
    ? ''
    : successful.length === 1
      ? successful[0].finalName
      : t('Готовые фотографии', 'Resized photos');
  const totalOut = successful.reduce((sum, result) => sum + result.finalBytes, 0);
  el.resultMeta.textContent = successful.length
    ? t(
        `${successful.length} ${successful.length === 1 ? 'файл' : 'файлов'} · итого ${formatFileSize(totalOut, 'ru')}`,
        `${successful.length} ${successful.length === 1 ? 'file' : 'files'} · ${formatFileSize(totalOut, 'en')} total`,
      )
    : '';
  el.downloadBtn.hidden = successful.length !== 1;
  el.zipBtn.hidden = successful.length < 2;
  el.zipBtn.disabled = !successful.length || Boolean(state.zipRun);
  el.zipLabel.textContent = state.zipRun
    ? t('Готовим ZIP…', 'Preparing ZIP…')
    : t(`Скачать ZIP (${successful.length})`, `Download ZIP (${successful.length})`);
  el.continueConvert.hidden = !successful.length || Boolean(state.busy);
  el.continueCompress.hidden = !successful.length || Boolean(state.busy);
  el.continuePdf.hidden = !successful.length || Boolean(state.busy);

  state.items.forEach((item) => {
    const result = state.results.get(item.id);
    const row = document.createElement('div');
    row.className = `batch-row${result?.status === 'error' ? ' is-error' : ''}`;
    const thumb = document.createElement('div');
    thumb.className = 'batch-row__thumb';
    const image = document.createElement('img');
    image.src = item.thumb;
    image.alt = '';
    thumb.append(image);
    const main = document.createElement('div');
    main.className = 'batch-row__main';
    const name = document.createElement('strong');
    name.textContent = result?.finalName || item.name;
    main.append(name);
    const weights = document.createElement('div');
    weights.className = 'batch-row__weights';
    const before = document.createElement('span');
    before.textContent = `${item.widthPx} × ${item.heightPx} px · ${formatFileSize(item.sizeBytes, IS_EN ? 'en' : 'ru')}`;
    weights.append(before);
    if (result?.status === 'ok') {
      const after = document.createElement('span');
      after.textContent = `${result.widthPx} × ${result.heightPx} px · ${formatFileSize(result.finalBytes, IS_EN ? 'en' : 'ru')}`;
      weights.append(after);
    }
    main.append(weights);
    const status = document.createElement('div');
    status.className = 'batch-row__status';
    if (!result) {
      status.textContent = state.busy ? t('Обрабатываем…', 'Processing…') : t('Ожидает обработки', 'Waiting');
    } else if (result.status === 'ok') {
      status.textContent = result.unchanged
        ? t('Размер уже подходит. Исходник скопирован.', 'The size already fits. The original was copied.')
        : t('Размер изменён.', 'Size changed.');
    } else {
      status.textContent = result.message;
    }
    main.append(status);
    const actions = document.createElement('div');
    actions.className = 'batch-row__actions';
    if (result?.status === 'ok') {
      const download = document.createElement('button');
      download.type = 'button';
      download.className = 'small-download';
      download.dataset.action = 'download';
      download.dataset.id = String(item.id);
      download.dataset.tip = t('Скачать', 'Download');
      download.setAttribute('aria-label', t(`Скачать: ${result.finalName}`, `Download: ${result.finalName}`));
      download.append(makeIcon('icon-download'));
      actions.append(download);
    }
    row.append(thumb, main, actions);
    el.resultList.append(row);
  });
}

function onResultAction(event) {
  const button = event.target.closest('button[data-action="download"]');
  if (!button) return;
  const result = state.results.get(Number(button.dataset.id));
  if (result?.status === 'ok') triggerDownload(result.finalBlob, result.finalName);
}

async function processAll(token) {
  const settings = readSettings();
  const items = state.items.map((item) => ({ ...item }));
  state.busy = 'resize';
  clearProcessError();
  setStatus(el.processStatus, t('Изменяем размер фотографий…', 'Resizing photos…'));
  render();
  try {
    for (const item of items) {
      if (token !== state.token) return;
      let result;
      try {
        const size = computeResizeSize(item.widthPx, item.heightPx, settings);
        const sourceFormat = item.sourceType === 'image/png'
          ? 'png'
          : item.sourceType === 'image/webp'
            ? 'webp'
            : 'jpeg';
        const extension = extensionForType(item.sourceType);
        const base = sanitizeFileBase(item.name, t('изображение', 'image'));
        if (!size.changed || size.width === item.widthPx && size.height === item.heightPx) {
          result = {
            status: 'ok',
            unchanged: true,
            finalBlob: item.blob,
            finalBytes: item.sizeBytes,
            originalBytes: item.sizeBytes,
            finalName: `${base}.${extension}`,
            widthPx: item.widthPx,
            heightPx: item.heightPx,
          };
        } else if (sourceFormat === 'webp' && !supportsWebpEncoding()) {
          throw new ImageToolError('webp-unsupported');
        } else {
          const rendered = await resizeImageBlob(item.blob, {
            width: size.width,
            height: size.height,
            format: sourceFormat,
            quality: 0.9,
            allowWebp: true,
          });
          if (rendered.type !== mimeForFormat(sourceFormat) ||
              rendered.widthPx !== size.width || rendered.heightPx !== size.height) {
            throw new Error('encoder-mismatch');
          }
          result = {
            status: 'ok',
            unchanged: false,
            finalBlob: rendered.blob,
            finalBytes: rendered.blob.size,
            originalBytes: item.sizeBytes,
            finalName: `${base}-${size.width}x${size.height}.${extensionForType(rendered.type)}`,
            widthPx: rendered.widthPx,
            heightPx: rendered.heightPx,
          };
        }
      } catch (error) {
        result = {
          status: 'error',
          originalBytes: item.sizeBytes,
          finalBytes: 0,
          finalName: item.name,
          message: error?.code === 'webp-unsupported'
            ? t('Браузер не умеет сохранять WebP. Конвертируйте фото в JPG или PNG.', 'This browser cannot save WebP. Convert the photo to JPG or PNG.')
            : error?.message === 'encoder-mismatch'
              ? t('Браузер вернул неожиданный размер или формат. Попробуйте другое значение.', 'The browser returned an unexpected size or format. Try another value.')
              : t('Не удалось изменить размер. Попробуйте другое значение.', 'Could not resize this file. Try another value.'),
        };
      }
      if (token !== state.token) return;
      state.results.set(item.id, result);
      render();
    }
    const ok = [...state.results.values()].some((result) => result.status === 'ok');
    setStatus(el.processStatus, ok
      ? t('Готово. Проверьте размеры и скачайте фотографии.', 'Ready. Check the sizes and download the photos.')
      : t('Не удалось изменить размер фотографий.', 'The photos could not be resized.'), ok ? 'is-success' : 'is-error');
  } finally {
    if (token === state.token) {
      state.busy = null;
      render();
    }
  }
}

async function downloadZip() {
  if (state.zipRun) return;
  const entries = state.items
    .map((item) => state.results.get(item.id))
    .filter((result) => result?.status === 'ok')
    .map((result) => ({ name: result.finalName, blob: result.finalBlob }));
  if (!entries.length) return;
  const run = {};
  state.zipRun = run;
  renderResults();
  try {
    const archive = await buildBlobZip(entries);
    if (state.zipRun !== run) return;
    triggerDownload(archive, zipName());
  } catch {
    showProcessError(t('Не удалось собрать ZIP. Скачайте файлы по одному.', 'The ZIP could not be built. Download the files one by one.'));
  } finally {
    if (state.zipRun === run) {
      state.zipRun = null;
      renderResults();
    }
  }
}

function clearAll() {
  state.generation += 1;
  state.token += 1;
  state.items = [];
  state.errors = [];
  state.results.clear();
  state.busy = null;
  state.reserved = 0;
  state.zipRun = null;
  el.fileInput.value = '';
  clearProcessError();
  setStatus(el.fileStatus, '');
  setStatus(el.processStatus, '');
  renderErrors();
  render();
}

}
