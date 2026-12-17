import { bindQuickSettings } from '../shared/quick-settings.js';
import { mountImageDescription } from '../shared/ai-experiments.js';
import { initLanguage } from '../shared/lang.js';
import { makeIcon } from '../shared/icons.js';
import { isActiveView } from '../shared/nav-guard.js';
import { bindFilePicker, photoQueueRow, setToolState } from '../shared/tool-ui.js';
import { registerDestination, bindOutputAction } from '../shared/handoff.js';
import { registerImageResults } from '../shared/files-action.js';
import {
  MAX_FILES,
  decodeImageBlob, makeThumbnail, closeSource,
  extensionForType,
  formatFileSize,
  mimeForFormat,
  renderImageBlob,
  sanitizeFileBase,
  triggerDownload,
} from '../shared/image-tools.js';
import {
  imageErrorMessage,
  photoDetail,
  readPhotoFiles,
} from '../shared/image-batch-ui.js';
import { buildBlobZip } from '../shared/zip.js';
import { convertHeif, MAX_HEIF_FILES, heifErrorMessage } from '../shared/heif.js';
import { acquireHeavyTask } from '../shared/heavy-task.js';

if (isActiveView(import.meta.url)) {
  bindQuickSettings(document.body);

const IS_EN = String(document.documentElement.lang || 'ru').toLowerCase().startsWith('en');
const t = (ru, en) => (IS_EN ? en : ru);
const HEIF_ONLY = document.body.dataset.imageInput === 'heif';
const BATCH_LIMIT = HEIF_ONLY ? MAX_HEIF_FILES : MAX_FILES;
const $ = (id) => document.getElementById(id);

const el = {
  fileInput: $('fileInput'),
  dropzone: $('dropzone'),
  clearAll: $('clearAll'),
  startOver: $('startOver'),
  fileStatus: $('fileStatus'),
  fileErrors: $('fileErrors'),
  queue: $('queue'),
  formatInputs: document.querySelectorAll('input[name="format"]'),
  quality: $('quality'),
  qualityError: $('qualityError'),
  fieldQuality: $('fieldQuality'),
  fieldAnimated: $('fieldAnimated'),
  allowAnimated: $('allowAnimated'),
  formatNotice: $('formatNotice'),
  convertBtn: $('convertBtn'),
  progress: $('convertProgress'),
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
  continueResize: $('continueResize'),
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
  controller: null,
};

const showSelected = bindFilePicker(el.fileInput, el.dropzone, addFiles, {
  blocked: () => Boolean(state.busy),
  limits: t(
    `${HEIF_ONLY ? 'HEIC/HEIF' : 'JPG, PNG, WebP или HEIC/HEIF'}. До ${BATCH_LIMIT} фото${HEIF_ONLY ? '' : ' (HEIC — до 20)'}, каждое до 25 МиБ и 40 Мп.`,
    `${HEIF_ONLY ? 'HEIC/HEIF' : 'JPG, PNG, WebP or HEIC/HEIF'}. Up to ${BATCH_LIMIT} photos${HEIF_ONLY ? '' : ' (HEIC: up to 20)'}, each up to 25 MiB and 40 MP.`,
  ),
});

const imageAI = HEIF_ONLY ? { update() {}, root: null } : mountImageDescription(el.convertBtn.closest('.panel'), { en: IS_EN, getImages: () => state.items.filter((item) => !item.heif) });
const cancelHeif = document.createElement('button');
cancelHeif.type = 'button'; cancelHeif.className = 'button button--ghost'; cancelHeif.textContent = t('Отменить', 'Cancel'); cancelHeif.hidden = true;
el.convertBtn.after(cancelHeif);
cancelHeif.addEventListener('click', () => { state.controller?.abort(); state.token += 1; state.busy = null; state.controller = null; setStatus(el.processStatus, t('Обработка отменена. Доступны только уже готовые файлы.', 'Processing cancelled. Only completed files are available.')); render(); });
const zipName = registerImageResults(getOutputs, state, renderResults,
  t('miniServices-konvertirovannye-foto.zip', 'miniServices-converted-photos.zip'));
init();

function init() {
  bindOutputAction(el.continueResize, getOutputs, showProcessError);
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
  el.startOver?.addEventListener('click', () => {
    clearAll();
    el.fileInput.focus();
  });
  el.queue.addEventListener('click', onQueueAction);
  el.resultList.addEventListener('click', onResultAction);
  el.convertBtn.addEventListener('click', () => {
    if (!state.busy && state.items.length && validate()) {
      state.results.clear();
      state.zipRun = null;
      processAll(++state.token);
    }
  });
  el.formatInputs.forEach((input) => input.addEventListener('change', markReady));
  el.quality.addEventListener('input', markReady);
  el.allowAnimated.addEventListener('change', markReady);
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

function formatOf(input) {
  return input?.checked ? input.value : 'jpeg';
}

function readSettings() {
  return {
    format: formatOf([...el.formatInputs].find((input) => input.checked)),
    quality: Number(String(el.quality.value).replace(',', '.')),
    allowAnimated: el.allowAnimated.checked,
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
  el.qualityError.textContent = '';
  el.qualityError.hidden = true;
  el.quality.removeAttribute('aria-invalid');
  let valid = true;
  if (!el.fieldQuality.hidden &&
      (!Number.isInteger(settings.quality) || settings.quality < 30 || settings.quality > 100)) {
    el.qualityError.textContent = t(
      'Введите целое число от 30 до 100.',
      'Enter a whole number from 30 to 100.',
    );
    el.qualityError.hidden = false;
    el.quality.setAttribute('aria-invalid', 'true');
    valid = false;
  }
  const animatedNeed = state.items.filter((item) =>
    item.animated && item.sourceType !== mimeForFormat(settings.format));
  if (animatedNeed.length && !settings.allowAnimated) {
    el.formatNotice.textContent = t(
      'В списке есть анимированные файлы. При смене формата останется только первый кадр. Подтвердите это или уберите такие файлы.',
      'The list contains animated files. Changing the format keeps only the first frame. Confirm this or remove those files.',
    );
    el.formatNotice.hidden = false;
    valid = false;
  } else if (settings.format === 'jpeg' && state.items.some((item) => item.sourceType !== 'image/jpeg')) {
    el.formatNotice.textContent = t(
      'JPG не поддерживает прозрачность: прозрачный фон станет белым.',
      'JPG does not support transparency: a transparent background becomes white.',
    );
    el.formatNotice.hidden = false;
  } else {
    el.formatNotice.hidden = true;
  }
  return valid;
}

async function addFiles(files, { replace = false } = {}) {
  if (state.busy) return;
  const generation = state.generation;
  const room = BATCH_LIMIT - (replace ? 0 : state.items.length) - state.reserved;
  if (room <= 0) {
    state.errors = [t(
      `Уже добавлено ${BATCH_LIMIT} файлов — это предел. Удалите часть файлов.`,
      `There are already ${BATCH_LIMIT} files, which is the limit. Remove some files.`,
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
      maxFiles: BATCH_LIMIT,
      allowHeif: true,
      heifOnly: HEIF_ONLY,
      currentHeifCount: replace ? 0 : state.items.filter((item) => item.heif).length,
      isCurrent: () => generation === state.generation,
      en: IS_EN,
      onProgress: (done, total) => setStatus(el.fileStatus,
        t(`Читаем файлы: ${done} из ${total}…`, `Reading files: ${done} of ${total}…`)),
    });
    if (generation !== state.generation) return;
    if (read.limitReached) {
      state.errors = [t(
        `Уже добавлено ${BATCH_LIMIT} файлов — это предел. Удалите часть файлов.`,
        `There are already ${BATCH_LIMIT} files, which is the limit. Remove some files.`,
      )];
    } else {
      state.errors = read.errors;
      if (read.skipped) {
        state.errors.push(t(
          `Добавлено только ${read.accepted}: всего можно ${BATCH_LIMIT} файлов.`,
          `Only ${read.accepted} added: the limit is ${BATCH_LIMIT} files.`,
        ));
      }
      if (read.added.length) {
        if (replace) state.items = [];
        for (const item of read.added) {
          if (item.heif && state.items.filter((candidate) => candidate.heif).length >= MAX_HEIF_FILES) {
            state.errors.push(heifErrorMessage('heif-count', IS_EN)); continue;
          }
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
  cancelHeif.hidden = !state.controller;
  if (imageAI.root) imageAI.root.hidden = !state.items.some(item => !item.heif);
  imageAI.update();
  showSelected(state.items.length > 0);
  renderQueue();
  renderResults();
  const settings = readSettings();
  el.fieldQuality.hidden = settings.format === 'png' ||
    !state.items.some(item => item.heif || item.sourceType !== mimeForFormat(settings.format));
  if (!HEIF_ONLY) pageBody.querySelector('#heicHelp').hidden = !state.items.some(item => item.heif);
  if (el.fieldAnimated) {
    el.fieldAnimated.hidden = !state.items.some((item) => item.animated);
  }
  const disabled = !state.items.length || Boolean(state.busy || state.reserved) || !validate(settings);
  el.convertBtn.disabled = disabled;
  el.convertBtn.hidden = Boolean(state.busy);
  el.progress.hidden = !state.busy;
  el.progress.max = state.items.length || 1;
  el.progress.value = [...state.results.values()].length;
  pageBody.dataset.resultCount = String([...state.results.values()].filter((r) => r.status === 'ok').length);
  setToolState(el.dropzone, {
    hasFile: state.items.length > 0,
    processing: Boolean(state.busy),
    success: [...state.results.values()].some((r) => r.status === 'ok'),
    partial: [...state.results.values()].some((r) => r.status === 'ok') &&
      [...state.results.values()].some((r) => r.status === 'error'),
    error: state.errors.length > 0 || !el.processError.hidden,
  });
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
  el.convertBtn.classList.toggle('button--primary', !successful.length);
  el.convertBtn.classList.toggle('button--ghost', Boolean(successful.length));
  const totalIn = successful.reduce((sum, result) => sum + result.originalBytes, 0);
  const totalOut = successful.reduce((sum, result) => sum + result.finalBytes, 0);
  const hasResults = successful.length > 0;
  el.resultEmpty.hidden = true;
  el.resultBody.hidden = !hasResults;
  el.resultList.hidden = !hasResults;
  el.resultBadge.textContent = state.busy
    ? t('Обрабатываем', 'Processing')
    : successful.length
      ? t('Готово', 'Ready')
      : t('Локально', 'Local');
  el.resultName.textContent = !successful.length
    ? ''
    : successful.length === 1
      ? successful[0].finalName
      : t('Готовые фотографии', 'Converted photos');
  el.resultMeta.textContent = successful.length
    ? t(
        `${successful.length} ${successful.length === 1 ? 'файл' : 'файлов'} · было ${formatFileSize(totalIn, 'ru')}, стало ${formatFileSize(totalOut, 'ru')}`,
        `${successful.length} ${successful.length === 1 ? 'file' : 'files'} · ${formatFileSize(totalIn, 'en')} → ${formatFileSize(totalOut, 'en')}`,
      )
    : '';
  el.downloadBtn.hidden = successful.length !== 1;
  el.zipBtn.hidden = successful.length < 2;
  el.zipBtn.disabled = !successful.length || Boolean(state.zipRun);
  el.zipLabel.textContent = state.zipRun
    ? t('Готовим ZIP…', 'Preparing ZIP…')
    : t(`Скачать ZIP (${successful.length})`, `Download ZIP (${successful.length})`);
  el.continueResize.hidden = !successful.length || Boolean(state.busy);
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
    before.textContent = t(`Было: ${formatFileSize(item.sizeBytes, 'ru')}`, `Before: ${formatFileSize(item.sizeBytes, 'en')}`);
    weights.append(before);
    if (result?.status === 'ok') {
      const after = document.createElement('span');
      after.textContent = t(`Стало: ${formatFileSize(result.finalBytes, 'ru')}`, `After: ${formatFileSize(result.finalBytes, 'en')}`);
      weights.append(after);
    }
    main.append(weights);
    const status = document.createElement('div');
    status.className = 'batch-row__status';
    if (!result) {
      status.textContent = state.busy ? t('Обрабатываем…', 'Processing…') : t('Ожидает обработки', 'Waiting');
    } else if (result.status === 'ok') {
      status.textContent = result.unchanged
        ? t('Формат совпал. Исходник скопирован без перекодирования.', 'The format matched. The original was copied without re-encoding.')
        : t('Готово.', 'Ready.');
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
  let release;
  try { release = acquireHeavyTask('image-converter'); }
  catch { showProcessError(t('Во вкладке уже идёт тяжёлая обработка. Дождитесь её окончания или отмените её.', 'Another heavy task is running in this tab. Wait for it to finish or cancel it.')); return; }
  const controller = new AbortController(); state.controller = controller;
  const settings = readSettings();
  state.busy = 'convert';
  clearProcessError();
  setStatus(el.processStatus, t('Конвертируем фотографии…', 'Converting photos…'));
  render();
  const items = state.items.map((item) => ({ ...item }));
  try {
    for (const item of items) {
      if (token !== state.token) return;
      let result;
      try {
        const targetMime = mimeForFormat(settings.format);
        const extension = extensionForType(targetMime);
        const base = sanitizeFileBase(item.name, t('изображение', 'image'));
        if (item.heif) {
          const rendered = await convertHeif(item.blob, { format: settings.format, quality: settings.quality / 100, signal: controller.signal,
            onStage: (stage) => {
              if (token !== state.token || controller.signal.aborted) return;
              const labels = { engine: t('Загружаем локальный HEIC-декодер…', 'Loading the local HEIC decoder…'),
                decode: t('Декодируем HEIC на устройстве…', 'Decoding HEIC on your device…'), encode: t('Готовим изображение…', 'Preparing the image…') };
              setStatus(el.processStatus, labels[stage] || labels.decode);
            } });
          result = { status: 'ok', unchanged: false, finalBlob: rendered.blob, finalBytes: rendered.blob.size, originalBytes: item.sizeBytes,
            finalName: `${base}.${extension}`, widthPx: rendered.widthPx, heightPx: rendered.heightPx };
          const decoded = await decodeImageBlob(rendered.blob, { allowWebp: true });
          try {
            const original = state.items.find((candidate) => candidate.id === item.id);
            if (original && token === state.token) {
              original.thumb = makeThumbnail(decoded.source, rendered.widthPx, rendered.heightPx);
              original.widthPx = rendered.widthPx; original.heightPx = rendered.heightPx;
            }
          } finally { closeSource(decoded.source); }
        } else if (item.sourceType === targetMime) {
          result = {
            status: 'ok',
            unchanged: true,
            finalBlob: item.blob.type === targetMime ? item.blob : new Blob([item.blob], { type: targetMime }),
            finalBytes: item.sizeBytes,
            originalBytes: item.sizeBytes,
            finalName: `${base}.${extension}`,
          };
        } else if (item.animated && !settings.allowAnimated) {
          throw new Error('animated');
        } else {
          const rendered = await renderImageBlob(item.blob, {
            format: settings.format,
            quality: settings.quality / 100,
            allowWebp: true,
          });
          if (rendered.type !== targetMime) {
            throw new Error('encoder-mismatch');
          }
          result = {
            status: 'ok',
            unchanged: false,
            finalBlob: rendered.blob,
            finalBytes: rendered.blob.size,
            originalBytes: item.sizeBytes,
            finalName: `${base}.${extension}`,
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
          message: item.heif ? heifErrorMessage(error?.message, IS_EN) : error?.message === 'animated'
            ? t('Анимированный файл не перекодирован без подтверждения.', 'Animated file was not re-encoded without confirmation.')
            : error?.message === 'encoder-mismatch'
              ? t('Браузер вернул другой формат. Выберите PNG или JPG.', 'The browser returned a different format. Choose PNG or JPG.')
              : t('Не удалось конвертировать файл. Попробуйте другой формат.', 'Could not convert this file. Try another format.'),
        };
      }
      if (token !== state.token) return;
      state.results.set(item.id, result);
      render();
    }
    const ok = [...state.results.values()].some((result) => result.status === 'ok');
    setStatus(el.processStatus, ok
      ? t('Готово. Проверьте файлы и скачайте нужные.', 'Ready. Check the files and download what you need.')
      : t('Не удалось конвертировать файлы.', 'The files could not be converted.'), ok ? 'is-success' : 'is-error');
  } finally {
    release();
    if (token === state.token) {
      state.controller = null;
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
  state.controller?.abort(); state.controller = null;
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
