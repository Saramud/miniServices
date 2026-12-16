import { initLanguage } from '../shared/lang.js';
import { makeIcon } from '../shared/icons.js';
import { isActiveView } from '../shared/nav-guard.js';
import { bindFilePicker, photoQueueRow, setToolState } from '../shared/tool-ui.js';
import { registerDestination, bindOutputAction } from '../shared/handoff.js';
import { registerImageResults } from '../shared/files-action.js';
import {
  MAX_FILES,
  extensionForType,
  formatFileSize,
  renderImageBlob,
  sanitizeFileBase,
  triggerDownload,
} from '../shared/image-tools.js';
import { imageErrorMessage, photoDetail, readPhotoFiles } from '../shared/image-batch-ui.js';
import {
  jpegOrientation,
  metadataReport,
  stripImageMetadata,
} from '../shared/metadata.js';
import { buildBlobZip } from '../shared/zip.js';

if (isActiveView(import.meta.url)) {

const IS_EN = String(document.documentElement.lang || 'ru').toLowerCase().startsWith('en');
const t = (ru, en) => (IS_EN ? en : ru);
const $ = (id) => document.getElementById(id);

const el = {
  fileInput: $('fileInput'),
  dropzone: $('dropzone'),
  clearAll: $('clearAll'),
  startOver: $('startOver'),
  fileStatus: $('fileStatus'),
  fileErrors: $('fileErrors'),
  queue: $('queue'),
  cleanBtn: $('cleanBtn'),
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
  t('miniServices-bez-metadannyh.zip', 'miniServices-clean-photos.zip'));
init();

function init() {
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
  el.cleanBtn.addEventListener('click', () => {
    if (!state.busy && state.items.length) {
      state.results.clear();
      state.zipRun = null;
      processAll(++state.token);
    }
  });
  el.downloadBtn.addEventListener('click', () => {
    const result = [...state.results.values()].find((item) => item.status === 'ok');
    if (result) triggerDownload(result.finalBlob, result.finalName);
  });
  el.zipBtn.addEventListener('click', downloadZip);
  bindOutputAction(el.continueConvert, getOutputs, showProcessError);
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
  const hasResult = [...state.results.values()].some((r) => r.status === 'ok');
  el.cleanBtn.disabled = !state.items.length || Boolean(state.busy || state.reserved);
  el.cleanBtn.hidden = Boolean(state.busy);
  el.cleanBtn.classList.toggle('button--primary', !hasResult);
  el.cleanBtn.classList.toggle('button--ghost', hasResult);
  el.cleanBtn.textContent = hasResult
    ? t('Удалить снова', 'Remove again')
    : t('Удалить метаданные', 'Remove metadata');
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

function metadataLabel(list) {
  return list.length ? list.join(', ') : t('не найдены', 'none found');
}

function renderResults() {
  el.resultList.replaceChildren();
  const successful = state.items
    .map((item) => state.results.get(item.id))
    .filter((result) => result?.status === 'ok');
  const hasResults = successful.length > 0;
  pageBody.dataset.resultCount = String(successful.length);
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
      : t('Очищенные фотографии', 'Cleaned photos');
  const totalOut = successful.reduce((sum, result) => sum + result.finalBytes, 0);
  el.resultMeta.textContent = successful.length
    ? t(
        `${successful.length} ${successful.length === 1 ? 'файл' : 'файлов'} · ${formatFileSize(totalOut, 'ru')}`,
        `${successful.length} ${successful.length === 1 ? 'file' : 'files'} · ${formatFileSize(totalOut, 'en')}`,
      )
    : '';
  el.downloadBtn.hidden = successful.length !== 1;
  el.zipBtn.hidden = successful.length < 2;
  el.zipBtn.disabled = !successful.length || Boolean(state.zipRun);
  el.zipLabel.textContent = state.zipRun
    ? t('Готовим ZIP…', 'Preparing ZIP…')
    : t(`Скачать ZIP (${successful.length})`, `Download ZIP (${successful.length})`);
  for (const link of [el.continueConvert, el.continueResize, el.continueCompress, el.continuePdf]) {
    link.hidden = !successful.length || Boolean(state.busy);
  }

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
    const meta = document.createElement('div');
    meta.className = 'batch-row__weights';
    meta.textContent = result?.status === 'ok'
      ? t(`Было: ${metadataLabel(result.found)} · ${formatFileSize(item.sizeBytes, 'ru')} → ${formatFileSize(result.finalBytes, 'ru')}`,
        `Found: ${metadataLabel(result.found)} · ${formatFileSize(item.sizeBytes, 'en')} → ${formatFileSize(result.finalBytes, 'en')}`)
      : `${formatFileSize(item.sizeBytes, IS_EN ? 'en' : 'ru')}`;
    main.append(meta);
    const status = document.createElement('div');
    status.className = 'batch-row__status';
    if (!result) {
      status.textContent = state.busy ? t('Обрабатываем…', 'Processing…') : t('Ожидает обработки', 'Waiting');
    } else if (result.status === 'ok') {
      status.textContent = result.unchanged
        ? t('Метаданные не найдены. Исходник скопирован.', 'No metadata found. The original was copied.')
        : result.reencoded
          ? t('Метаданные удалены. Поворот из EXIF закреплён в пикселях.', 'Metadata removed. EXIF rotation was baked into pixels.')
          : t('Метаданные удалены и проверены.', 'Metadata removed and verified.');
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

async function cleanItem(item) {
  const bytes = new Uint8Array(await item.blob.arrayBuffer());
  const found = metadataReport(bytes, item.sourceType);
  const orientation = item.sourceType === 'image/jpeg' ? jpegOrientation(bytes) : 1;
  let outputBytes;
  let reencoded = false;
  if (orientation !== 1) {
    const rendered = await renderImageBlob(item.blob, {
      format: 'jpeg',
      quality: 0.95,
      allowWebp: true,
    });
    outputBytes = rendered.bytes;
    reencoded = true;
  } else {
    outputBytes = stripImageMetadata(bytes, item.sourceType);
  }
  const remaining = metadataReport(outputBytes, item.sourceType);
  if (remaining.length) throw new Error('metadata-remains');
  const extension = extensionForType(item.sourceType);
  const base = sanitizeFileBase(item.name, t('изображение', 'image'));
  return {
    status: 'ok',
    found,
    reencoded,
    unchanged: !found.length && !reencoded,
    finalBlob: new Blob([outputBytes], { type: item.sourceType }),
    finalBytes: outputBytes.byteLength,
    originalBytes: item.sizeBytes,
    finalName: !found.length && !reencoded
      ? item.name
      : `${base}-clean.${extension}`,
  };
}

async function processAll(token) {
  const items = state.items.map((item) => ({ ...item }));
  state.busy = 'clean';
  clearProcessError();
  setStatus(el.processStatus, t('Удаляем метаданные…', 'Removing metadata…'));
  render();
  try {
    for (const item of items) {
      if (token !== state.token) return;
      let result;
      try {
        result = await cleanItem(item);
      } catch (error) {
        result = {
          status: 'error',
          found: [],
          originalBytes: item.sizeBytes,
          finalBytes: 0,
          finalName: item.name,
          message: error?.message === 'metadata-remains'
            ? t('После удаления остался известный маркер метаданных. Файл не выдан как очищенный.', 'A known metadata marker remained. The file was not presented as clean.')
            : imageErrorMessage(error, IS_EN),
        };
      }
      if (token !== state.token) return;
      state.results.set(item.id, result);
      render();
    }
    const ok = [...state.results.values()].some((result) => result.status === 'ok');
    setStatus(el.processStatus, ok
      ? t('Готово. Проверьте строки и скачайте файлы.', 'Ready. Check the rows and download the files.')
      : t('Не удалось обработать файлы.', 'The files could not be processed.'), ok ? 'is-success' : 'is-error');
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
