import { initLanguage } from '../shared/lang.js';
import { makeIcon } from '../shared/icons.js';
import {
  MAX_FILE_BYTES,
  MAX_FILES,
  ImageToolError,
  closeSource,
  decodeImageBlob,
  extensionForType,
  formatFileSize,
  makeThumbnail,
  mimeForFormat,
  nextFrame,
  parseDecimal,
  plural,
  renderImageBlob,
  sanitizeFileBase,
  supportsWebpEncoding,
  triggerDownload,
} from '../shared/image-tools.js';
import { buildZip } from '../shared/zip.js';
import { isActiveView } from '../shared/nav-guard.js';

if (isActiveView(import.meta.url)) {

const IS_EN = String(document.documentElement.lang || 'ru')
  .toLowerCase()
  .startsWith('en');
const t = (ru, en) => (IS_EN ? en : ru);

const $ = (id) => document.getElementById(id);

const el = {
  fileInput: $('fileInput'),
  dropzone: $('dropzone'),
  exampleBtn: $('exampleBtn'),
  clearAll: $('clearAll'),
  fileStatus: $('fileStatus'),
  fileErrors: $('fileErrors'),
  queue: $('queue'),
  limitMb: $('limitMb'),
  maxWidth: $('maxWidth'),
  limitError: $('limitError'),
  widthError: $('widthError'),
  resultBadge: $('resultBadge'),
  batchList: $('batchList'),
  batchEmpty: $('batchEmpty'),
  totalOut: $('totalOut'),
  totalSub: $('totalSub'),
  savedOut: $('savedOut'),
  savedSub: $('savedSub'),
  countOut: $('countOut'),
  countSub: $('countSub'),
  zipBtn: $('zipBtn'),
  zipLabel: $('zipLabel'),
  processStatus: $('processStatus'),
  processError: $('processError'),
  formatInputs: document.querySelectorAll('input[name="format"]'),
};

// The active document can change during client-side navigation. This module
// keeps pointing at its own cached body while it finishes a compression.
const pageBody = el.dropzone.closest('body');

const state = {
  items: [],
  errors: [],
  results: new Map(),
  busy: null,
  token: 0,
  timer: 0,
  nextId: 1,
  generation: 0,
  reserved: 0,
};

init();

function init() {
  initLanguage();
  el.fileInput.addEventListener('change', (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (files.length) addFiles(files);
  });
  el.exampleBtn.addEventListener('click', loadExample);
  el.clearAll.addEventListener('click', clearAll);
  el.zipBtn.addEventListener('click', downloadZip);
  el.batchList.addEventListener('click', onRowAction);
  el.queue.addEventListener('click', onQueueAction);

  el.limitMb.addEventListener('input', scheduleProcess);
  el.maxWidth.addEventListener('input', scheduleProcess);
  document.querySelectorAll('input[name="format"]').forEach((input) => {
    input.addEventListener('change', scheduleProcess);
  });

  el.dropzone.addEventListener('dragenter', onDragEnter);
  el.dropzone.addEventListener('dragover', onDragEnter);
  el.dropzone.addEventListener('dragleave', onDragLeave);
  el.dropzone.addEventListener('dragend', onDragLeave);
  el.dropzone.addEventListener('drop', onDrop);

  render();
  clearProcessError();
}

function onDragEnter(event) {
  event.preventDefault();
  event.stopPropagation();
  el.dropzone.classList.add('is-dragging');
}

function onDragLeave(event) {
  event.preventDefault();
  event.stopPropagation();
  if (event.relatedTarget && el.dropzone.contains(event.relatedTarget)) return;
  el.dropzone.classList.remove('is-dragging');
}

function onDrop(event) {
  event.preventDefault();
  event.stopPropagation();
  el.dropzone.classList.remove('is-dragging');
  const files = Array.from(event.dataTransfer?.files || []);
  if (files.length) addFiles(files);
}

function imageErrorText(error) {
  if (error instanceof ImageToolError) {
    if (error.code === 'format') {
      return t(
        'это не JPG, PNG или WebP. Поддерживаются JPG, PNG и WebP',
        'not a JPG, PNG or WebP. JPG, PNG and WebP are supported',
      );
    }
    if (error.code === 'decode') {
      return t(
        'файл повреждён или не открылся. Пересохраните его и попробуйте снова',
        'the file is damaged or did not open. Save it again and retry',
      );
    }
    if (error.code === 'pixels') {
      return t(
        'больше 40 мегапикселей. Уменьшите фотографию',
        'over 40 megapixels. Reduce the photo',
      );
    }
    if (error.code === 'webp-unsupported') {
      return t(
        'этот браузер не умеет сохранять WebP. Выберите JPEG или PNG',
        'this browser cannot save WebP. Choose JPEG or PNG',
      );
    }
  }
  return t(
    'не удалось прочитать файл. Выберите другой JPG, PNG или WebP',
    'the file could not be read. Choose another JPG, PNG or WebP',
  );
}

async function addFiles(files) {
  const generation = state.generation;
  const room = MAX_FILES - state.items.length - state.reserved;
  if (room <= 0) {
    state.errors = [
      t(
        `Уже добавлено ${MAX_FILES} файлов — это предел. Удалите часть файлов.`,
        `There are already ${MAX_FILES} files, which is the limit. Remove some files.`,
      ),
    ];
    renderErrors();
    return;
  }

  const accepted = files.slice(0, room);
  const skipped = files.length - accepted.length;
  state.reserved += accepted.length;
  state.errors = [];
  renderErrors();
  setFileStatus(t('Читаем файлы…', 'Reading files…'));

  let completed = 0;
  const added = [];
  try {
    for (const file of accepted) {
      if (generation !== state.generation) return;
      try {
        if (file.size > MAX_FILE_BYTES) {
          throw new ImageToolError(
            'size',
            t(
              `больше 25 МБ (${formatFileSize(file.size, 'ru')}). Уменьшите файл`,
              `larger than 25 MB (${formatFileSize(file.size, 'en')}). Reduce it`,
            ),
          );
        }
        const decoded = await decodeImageBlob(file, { allowWebp: true });
        let thumb = '';
        try {
          if (generation !== state.generation) return;
          thumb = makeThumbnail(
            decoded.source,
            decoded.widthPx,
            decoded.heightPx,
            0,
          );
        } finally {
          closeSource(decoded.source);
        }
        if (generation !== state.generation) return;
        added.push({
          name: file.name || t('фотография', 'photo'),
          blob: file,
          widthPx: decoded.widthPx,
          heightPx: decoded.heightPx,
          thumb,
          sizeBytes: file.size,
          sourceType: decoded.type,
          animated: decoded.animated,
          kind: 'file',
        });
      } catch (error) {
        if (generation !== state.generation) return;
        const message =
          error instanceof ImageToolError && error.code === 'size'
            ? error.message
            : imageErrorText(error);
        state.errors.push(`${file.name}: ${message}.`);
      }
      completed += 1;
      if (generation !== state.generation) return;
      setFileStatus(
        t(
          `Читаем файлы: ${completed} из ${accepted.length}…`,
          `Reading files: ${completed} of ${accepted.length}…`,
        ),
      );
    }

    if (generation !== state.generation) return;
    for (const item of added) {
      item.id = state.nextId;
      state.nextId += 1;
    }
    state.items.push(...added);

    if (skipped > 0) {
      state.errors.push(
        t(
          `Добавлено только ${room} файлов: всего можно ${MAX_FILES}.`,
          `Only ${room} files were added: the limit is ${MAX_FILES}.`,
        ),
      );
    }

    updateFileStatus();
    render();
    renderErrors();
    scheduleProcess();
  } finally {
    if (generation === state.generation) {
      state.reserved = Math.max(0, state.reserved - accepted.length);
    }
  }
}

async function loadExample() {
  const generation = state.generation;
  if (MAX_FILES - state.items.length - state.reserved < 3) {
    state.errors = [
      t(
        `Для примера нужно место ещё для 3 файлов. Удалите часть файлов, чтобы всего было не больше ${MAX_FILES}.`,
        `The example needs room for 3 more files. Remove some files so the total is at most ${MAX_FILES}.`,
      ),
    ];
    renderErrors();
    return;
  }
  state.reserved += 3;
  state.errors = [];
  renderErrors();
  setFileStatus(t('Готовим встроенный пример…', 'Preparing the built-in example…'));
  const added = [];

  try {
    const large = await makeNoiseJpeg(2200, 1400);
    if (generation !== state.generation) return;
    const transparent = await makeTransparentPng(900);
    if (generation !== state.generation) return;
    const small = await makeSmallJpeg();
    if (generation !== state.generation) return;

    for (const example of [large, transparent, small]) {
      const decoded = await decodeImageBlob(example.blob);
      let thumb = '';
      try {
        if (generation !== state.generation) return;
        thumb = makeThumbnail(
          decoded.source,
          decoded.widthPx,
          decoded.heightPx,
          0,
        );
      } finally {
        closeSource(decoded.source);
      }
      if (generation !== state.generation) return;
      added.push({
        name: example.name,
        blob: example.blob,
        widthPx: decoded.widthPx,
        heightPx: decoded.heightPx,
        thumb,
        sizeBytes: example.blob.size,
        sourceType: decoded.type,
        animated: decoded.animated,
        kind: 'example',
      });
    }

    if (generation !== state.generation) return;
    for (const item of added) {
      item.id = state.nextId;
      state.nextId += 1;
    }
    state.items.push(...added);
    setFileStatus(
      t(
        'Открыт демонстрационный набор: крупный JPEG, прозрачный PNG и файл меньше лимита.',
        'The demo set is open: a large JPEG, a transparent PNG and a file already under the limit.',
      ),
      'is-success',
    );
    render();
    renderErrors();
    scheduleProcess();
  } catch {
    if (generation !== state.generation) return;
    state.errors = [
      t(
        'Не удалось подготовить пример. Обновите страницу и попробуйте снова.',
        'The example could not be prepared. Reload the page and try again.',
      ),
    ];
    renderErrors();
    setFileStatus('');
  } finally {
    if (generation === state.generation) {
      state.reserved = Math.max(0, state.reserved - 3);
    }
  }
}

async function makeNoiseJpeg(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('canvas');
  const image = ctx.createImageData(width, height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      image.data[index] = (x * 7 + y * 3 + ((x * y) % 251)) % 256;
      image.data[index + 1] = (y * 5 + x * 2 + ((x + y) % 239)) % 256;
      image.data[index + 2] = (x * 3 + y * 11 + ((x * 13 + y) % 241)) % 256;
      image.data[index + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.fillRect(40, height - 120, width - 80, 70);
  ctx.fillStyle = '#101b33';
  ctx.font = `700 ${Math.round(height * 0.055)}px Georgia, serif`;
  ctx.fillText(
    t('ПРИМЕР · КРУПНЫЙ JPEG', 'EXAMPLE · LARGE JPEG'),
    60,
    height - 70,
  );
  const blob = await new Promise((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', 0.95),
  );
  if (!blob) throw new Error('encode');
  return {
    blob,
    name: t('пример-крупный.jpg', 'example-large.jpg'),
  };
}

async function makeTransparentPng(size) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) throw new Error('canvas');
  ctx.clearRect(0, 0, size, size);
  ctx.fillStyle = '#2149c9';
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size * 0.34, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#e6b83d';
  ctx.fillRect(size * 0.08, size * 0.08, size * 0.16, size * 0.16);
  ctx.fillStyle = '#101b33';
  ctx.font = `700 ${Math.round(size * 0.07)}px Georgia, serif`;
  ctx.textAlign = 'center';
  ctx.fillText(t('ПРОЗРАЧНЫЙ PNG', 'TRANSPARENT PNG'), size / 2, size * 0.86);
  const blob = await new Promise((resolve) =>
    canvas.toBlob(resolve, 'image/png'),
  );
  if (!blob) throw new Error('encode');
  return {
    blob,
    name: t('пример-прозрачный.png', 'example-transparent.png'),
  };
}

async function makeSmallJpeg() {
  const canvas = document.createElement('canvas');
  canvas.width = 480;
  canvas.height = 320;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('canvas');
  ctx.fillStyle = '#f5f0e3';
  ctx.fillRect(0, 0, 480, 320);
  ctx.fillStyle = '#0c6550';
  ctx.fillRect(0, 220, 480, 100);
  ctx.fillStyle = '#101b33';
  ctx.font = '700 44px Georgia, serif';
  ctx.fillText(t('МАЛЕНЬКИЙ ФАЙЛ', 'SMALL FILE'), 32, 130);
  const blob = await new Promise((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', 0.88),
  );
  if (!blob) throw new Error('encode');
  return {
    blob,
    name: t('пример-маленький.jpg', 'example-small.jpg'),
  };
}

function render() {
  renderQueue();
  renderResults();
}

function renderQueue() {
  el.queue.replaceChildren();
  pageBody.dataset.hasFile = state.items.length ? 'true' : 'false';
  if (!state.items.length) return;

  state.items.forEach((item, index) => {
    const row = document.createElement('div');
    row.className = 'queue-item';
    row.dataset.id = String(item.id);
    const thumb = document.createElement('div');
    thumb.className = 'queue-item__thumb';
    const img = document.createElement('img');
    img.src = item.thumb;
    img.alt = '';
    thumb.append(img);

    const text = document.createElement('div');
    text.className = 'queue-item__text';
    const strong = document.createElement('strong');
    strong.textContent = item.name;
    strong.title = item.name;
    const meta = document.createElement('span');
    const sourceLabel =
      item.sourceType === 'image/webp'
        ? 'WebP'
        : item.sourceType === 'image/png'
          ? 'PNG'
          : 'JPG';
    meta.textContent = `${item.widthPx} × ${item.heightPx} px · ${formatFileSize(
      item.sizeBytes,
      IS_EN ? 'en' : 'ru',
    )} · ${sourceLabel}${item.animated ? ` · ${t('анимация', 'animated')}` : ''}`;
    text.append(strong, meta);

    const actions = document.createElement('div');
    actions.className = 'queue-item__actions';
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'icon-button icon-button--danger';
    remove.dataset.action = 'remove';
    remove.dataset.id = String(item.id);
    const removeLabel = t(`Удалить файл: ${item.name}`, `Remove file: ${item.name}`);
    remove.dataset.tip = t('Удалить', 'Remove');
    remove.setAttribute('aria-label', removeLabel);
    remove.append(makeIcon('icon-trash'));
    actions.append(remove);

    row.append(thumb, text, actions);
    el.queue.append(row);
  });
}

function renderResults() {
  el.batchList.replaceChildren();
  const results = state.items.map((item) => state.results.get(item.id));
  const successful = results.filter((result) => result?.status === 'ok');

  if (!state.items.length) {
    el.batchEmpty.hidden = false;
    el.batchList.hidden = true;
  } else {
    el.batchEmpty.hidden = true;
    el.batchList.hidden = false;
  }

  state.items.forEach((item, index) => {
    const result = state.results.get(item.id);
    const row = document.createElement('div');
    row.className = `batch-row${result?.status === 'error' ? ' is-error' : ''}`;

    const thumb = document.createElement('div');
    thumb.className = 'batch-row__thumb';
    const img = document.createElement('img');
    img.src = item.thumb;
    img.alt = '';
    thumb.append(img);

    const main = document.createElement('div');
    main.className = 'batch-row__main';
    const name = document.createElement('strong');
    name.textContent = result?.finalName || item.name;
    main.append(name);

    const weights = document.createElement('div');
    weights.className = 'batch-row__weights';
    const source = document.createElement('span');
    source.textContent = t(
      `Было: ${formatFileSize(item.sizeBytes, 'ru')}`,
      `Before: ${formatFileSize(item.sizeBytes, 'en')}`,
    );
    const target = document.createElement('span');
    target.textContent = result
      ? t(
          `Стало: ${formatFileSize(result.finalBytes, 'ru')}`,
          `After: ${formatFileSize(result.finalBytes, 'en')}`,
        )
      : t('Стало: —', 'After: —');
    weights.append(source, target);
    main.append(weights);

    const status = document.createElement('div');
    status.className = 'batch-row__status';
    if (!result) {
      status.textContent =
        state.busy === 'process'
          ? t('Обрабатываем…', 'Processing…')
          : t('Ожидает обработки', 'Waiting to be processed');
    } else if (result.status === 'ok') {
      const base = result.unchanged
        ? t(
            'Уже укладывается — сохранён побайтно.',
            'Already fits — saved byte-for-byte.',
          )
        : t('Готово к скачиванию.', 'Ready to download.');
      status.textContent =
        result.unchanged || !item.animated
          ? base
          : `${base} ${t(
              'При пережатии сохранён только первый кадр.',
              'Only the first frame was kept when re-encoding.',
            )}`;
    } else {
      status.textContent = result.message;
    }
    main.append(status);

    const actions = document.createElement('div');
    actions.className = 'batch-row__actions';
    const download = document.createElement('button');
    download.type = 'button';
    download.className = 'small-download';
    download.dataset.action = 'download';
    download.dataset.id = String(item.id);
    download.disabled = result?.status !== 'ok';
    const downloadLabel = t(
      `Скачать: ${result?.finalName || item.name}`,
      `Download: ${result?.finalName || item.name}`,
    );
    download.dataset.tip = t('Скачать', 'Download');
    download.setAttribute('aria-label', downloadLabel);
    download.append(makeIcon('icon-download'));
    actions.append(download);

    row.append(thumb, main, actions);
    el.batchList.append(row);
  });

  const totalIn = successful.reduce(
    (sum, result) => sum + result.originalBytes,
    0,
  );
  const totalOut = successful.reduce(
    (sum, result) => sum + result.finalBytes,
    0,
  );
  const saved = Math.max(0, totalIn - totalOut);

  el.countOut.textContent = String(successful.length);
  el.countSub.textContent = t(
    `из ${state.items.length} файлов`,
    `of ${state.items.length} files`,
  );
  el.totalOut.textContent = successful.length
    ? formatFileSize(totalOut, IS_EN ? 'en' : 'ru')
    : '—';
  el.totalSub.textContent = t('сумма готовых', 'sum of ready files');
  el.savedOut.textContent = successful.length
    ? formatFileSize(saved, IS_EN ? 'en' : 'ru')
    : '—';
  el.savedSub.textContent = t('экономия', 'saved');

  el.zipBtn.disabled = successful.length === 0 || state.busy === 'process';
  el.zipLabel.textContent = t(
    `Скачать ZIP (${successful.length})`,
    `Download ZIP (${successful.length})`,
  );
  el.zipBtn.dataset.tip = el.zipLabel.textContent;
  el.resultBadge.textContent =
    state.busy === 'process'
      ? t('Обрабатываем', 'Processing')
      : successful.length
        ? t('Готово', 'Ready')
        : t('Локально', 'Local');
}

function onRowAction(event) {
  const button = event.target.closest('button[data-action="download"]');
  if (!button) return;
  const id = Number(button.dataset.id);
  const result = state.results.get(id);
  if (result?.status === 'ok') {
    triggerDownload(result.finalBlob, result.finalName);
  }
}

function focusRemove(itemId) {
  const row = el.queue.querySelector(`.queue-item[data-id="${itemId}"]`);
  const button = row?.querySelector('button[data-action="remove"]');
  if (!button) return false;
  button.focus();
  return true;
}

function updateFileStatus() {
  const count = state.items.length;
  setFileStatus(
    count
      ? t(`Файлов в списке: ${count}.`, `Files in the list: ${count}.`)
      : '',
    count ? 'is-success' : '',
  );
}

function onQueueAction(event) {
  const button = event.target.closest('button[data-action="remove"]');
  if (!button || button.disabled) return;
  const id = Number(button.dataset.id);
  const index = state.items.findIndex((item) => item.id === id);
  if (index < 0) return;
  state.items.splice(index, 1);
  const neighbor = state.items[index] || state.items[index - 1];
  render();
  updateFileStatus();
  scheduleProcess();
  if (!neighbor || !focusRemove(neighbor.id)) el.fileInput.focus();
}

function readSettings() {
  const limitMb = parseDecimal(el.limitMb.value);
  const maxWidthRaw = el.maxWidth.value.trim();
  const maxWidth = maxWidthRaw ? parseDecimal(maxWidthRaw) : null;
  let format = 'keep';
  for (const input of el.formatInputs) {
    if (input.checked) format = input.value;
  }

  return { limitMb, maxWidth, format };
}

function validate(settings = readSettings()) {
  clearSettingsErrors();
  let valid = true;

  if (!Number.isFinite(settings.limitMb) || settings.limitMb <= 0) {
    el.limitError.textContent = t(
      'Введите предел больше нуля, например 1 (МБ).',
      'Enter a limit above zero, for example 1 (MB).',
    );
    el.limitError.hidden = false;
    el.limitMb.setAttribute('aria-invalid', 'true');
    valid = false;
  } else if (settings.limitMb > 25) {
    el.limitError.textContent = t(
      'Предел не может быть больше 25 МБ.',
      'The limit cannot be above 25 MB.',
    );
    el.limitError.hidden = false;
    el.limitMb.setAttribute('aria-invalid', 'true');
    valid = false;
  }

  if (
    settings.maxWidth !== null &&
    (!Number.isFinite(settings.maxWidth) ||
      settings.maxWidth < 64 ||
      settings.maxWidth > 12_000)
  ) {
    el.widthError.textContent = t(
      'Ширина должна быть от 64 до 12 000 px. Оставьте поле пустым, чтобы не ограничивать.',
      'Width must be between 64 and 12,000 px. Leave the field empty to skip this limit.',
    );
    el.widthError.hidden = false;
    el.maxWidth.setAttribute('aria-invalid', 'true');
    valid = false;
  }

  return valid;
}

function settingsValid() {
  const settings = readSettings();
  return (
    Number.isFinite(settings.limitMb) &&
    settings.limitMb > 0 &&
    settings.limitMb <= 25 &&
    (settings.maxWidth === null ||
      (Number.isFinite(settings.maxWidth) &&
        settings.maxWidth >= 64 &&
        settings.maxWidth <= 12_000))
  );
}

function clearSettingsErrors() {
  el.limitError.textContent = '';
  el.limitError.hidden = true;
  el.limitMb.removeAttribute('aria-invalid');
  el.widthError.textContent = '';
  el.widthError.hidden = true;
  el.maxWidth.removeAttribute('aria-invalid');
}

function scheduleProcess() {
  window.clearTimeout(state.timer);
  state.token += 1;
  state.busy = null;
  state.results.clear();
  clearProcessError();
  setProcessStatus('');
  renderResults();

  if (!state.items.length) {
    updateButtons();
    return;
  }
  if (!validate()) {
    setProcessStatus(
      t('Исправьте параметры обработки.', 'Fix the processing settings.'),
    );
    updateButtons();
    return;
  }

  const token = state.token;
  state.timer = window.setTimeout(() => processAll(token), 360);
}

async function processAll(token) {
  if (token !== state.token) return;
  const settings = readSettings();
  const items = state.items.map((item) => ({ ...item }));
  state.busy = 'process';
  clearProcessError();
  renderResults();
  updateButtons();

  try {
    for (let index = 0; index < items.length; index += 1) {
      if (token !== state.token) return;
      const item = items[index];
      setProcessStatus(
        t(
          `Обрабатываем файл ${index + 1} из ${items.length}: ${item.name}`,
          `Processing file ${index + 1} of ${items.length}: ${item.name}`,
        ),
      );
      let result;
      try {
        result = await processItem(item, settings, token);
      } catch (error) {
        if (token !== state.token || error?.message === 'stale') return;
        result = {
          status: 'error',
          originalBytes: item.sizeBytes,
          finalBytes: 0,
          finalName: item.name,
          message:
            error instanceof ImageToolError && error.code === 'webp-unsupported'
              ? t(
                  'Этот браузер не умеет сохранять WebP. Выберите JPEG или PNG.',
                  'This browser cannot save WebP. Choose JPEG or PNG.',
                )
              : t(
                  'Не удалось обработать этот файл. Остальные результаты доступны.',
                  'This file could not be processed. The other results are still available.',
                ),
        };
      }
      if (token !== state.token) return;
      state.results.set(item.id, result);
      renderResults();
      if (index % 2 === 1) await nextFrame();
    }
    setProcessStatus(
      t(
        'Обработка завершена. Проверьте строки и скачайте нужные файлы.',
        'Processing finished. Check the rows and download the files you need.',
      ),
      'is-success',
    );
  } catch (error) {
    if (token !== state.token) return;
    showProcessError(
      error instanceof Error && error.message
        ? error.message
        : t('Не удалось обработать файлы.', 'The files could not be processed.'),
    );
  } finally {
    if (token === state.token) {
      state.busy = null;
      renderResults();
      updateButtons();
    }
  }
}

async function processItem(item, settings, token) {
  const limitBytes = Math.round(settings.limitMb * 1_000_000);
  const sourceFormat =
    item.sourceType === 'image/png'
      ? 'png'
      : item.sourceType === 'image/webp'
        ? 'webp'
        : 'jpeg';
  const format = settings.format === 'keep' ? sourceFormat : settings.format;
  const mime = mimeForFormat(format);
  const base = sanitizeFileBase(item.name, t('изображение', 'image'));
  const widthCap =
    settings.maxWidth !== null
      ? Math.min(item.widthPx, Math.round(settings.maxWidth))
      : item.widthPx;

  const alreadyFits =
    settings.format === 'keep' &&
    item.sizeBytes <= limitBytes &&
    (settings.maxWidth === null || item.widthPx <= settings.maxWidth);

  if (alreadyFits) {
    const sourceExt = extensionForType(item.sourceType);
    const nameExt = (
      String(item.name).match(/\.([^.]+)$/)?.[1] || ''
    ).toLowerCase();
    const extensionMatches =
      nameExt === sourceExt || (sourceExt === 'jpg' && nameExt === 'jpeg');
    return {
      status: 'ok',
      unchanged: true,
      finalBlob:
        item.blob.type === item.sourceType
          ? item.blob
          : new Blob([item.blob], { type: item.sourceType }),
      finalBytes: item.sizeBytes,
      originalBytes: item.sizeBytes,
      finalName: extensionMatches ? item.name : `${base}.${sourceExt}`,
    };
  }

  const finalName = `${base}.${extensionForType(mime)}`;

  if (format === 'webp' && !supportsWebpEncoding()) {
    return {
      status: 'error',
      originalBytes: item.sizeBytes,
      finalBytes: 0,
      finalName,
      message: t(
        'Этот браузер не умеет сохранять WebP. Выберите JPEG или PNG.',
        'This browser cannot save WebP. Choose JPEG or PNG.',
      ),
    };
  }

  let width = widthCap;
  let best = null;
  let attempts = 0;
  const qualities = [0.88, 0.76, 0.64, 0.52, 0.42, 0.34, 0.3];

  while (width >= 1 && attempts < 28) {
    const qualityList = format === 'png' ? [undefined] : qualities;
    for (const quality of qualityList) {
      if (attempts >= 28) break;
      if (token !== state.token) throw new Error('stale');
      const rendered = await renderImageBlob(item.blob, {
        maxWidth: width,
        format,
        quality,
        allowWebp: true,
      });
      attempts += 1;
      if (!best || rendered.bytes.length < best.bytes.length) {
        best = rendered;
      }
      if (rendered.bytes.length <= limitBytes) {
        return {
          status: 'ok',
          unchanged: false,
          finalBlob: rendered.blob,
          finalBytes: rendered.bytes.length,
          originalBytes: item.sizeBytes,
          finalName,
        };
      }
    }
    width = Math.floor(width * 0.8);
  }

  return {
    status: 'error',
    originalBytes: item.sizeBytes,
    finalBytes: best?.bytes.length || item.sizeBytes,
    finalName,
    message: t(
      `Не удалось уложиться в ${settings.limitMb} МБ даже при минимальном размере. Увеличьте предел или уберите ограничение ширины.`,
      `Could not fit under ${settings.limitMb} MB even at the smallest size. Raise the limit or relax the width cap.`,
    ),
  };
}

function updateButtons() {
  const successful = Array.from(state.results.values()).filter(
    (result) => result.status === 'ok',
  );
  el.zipBtn.disabled = successful.length === 0 || state.busy === 'process';
  el.zipLabel.textContent = t(
    `Скачать ZIP (${successful.length})`,
    `Download ZIP (${successful.length})`,
  );
  el.zipBtn.dataset.tip = el.zipLabel.textContent;
}

function downloadZip() {
  const token = state.token;
  const entries = state.items
    .map((item) => state.results.get(item.id))
    .filter((result) => result?.status === 'ok')
    .map((result) => ({
      name: result.finalName,
      blob: result.finalBlob,
    }));

  if (!entries.length) return;

  // The ZIP writer needs the actual bytes; read them only when the user asks.
  Promise.all(
    entries.map(async (entry) => {
      const bytes = new Uint8Array(await entry.blob.arrayBuffer());
      if (token !== state.token) throw new Error('stale');
      return { name: entry.name, bytes };
    }),
  )
    .then((withBytes) => {
      if (token !== state.token) return;
      const bytes = buildZip(withBytes);
      if (token !== state.token) return;
      triggerDownload(
        new Blob([bytes], { type: 'application/zip' }),
        t('miniServices-szhatye-foto.zip', 'miniServices-compressed-photos.zip'),
      );
    })
    .catch((error) => {
      if (token !== state.token || error?.message === 'stale') return;
      showProcessError(
        t(
          'Не удалось собрать ZIP. Скачайте файлы по одному.',
          'The ZIP could not be built. Download the files one by one.',
        ),
      );
    });
}

function clearAll() {
  state.generation += 1;
  state.reserved = 0;
  state.token += 1;
  window.clearTimeout(state.timer);
  state.items = [];
  state.errors = [];
  state.results.clear();
  state.busy = null;
  el.fileInput.value = '';
  render();
  renderErrors();
  clearSettingsErrors();
  clearProcessError();
  setFileStatus('');
  setProcessStatus('');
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

function setFileStatus(message, kind = '') {
  el.fileStatus.textContent = message;
  el.fileStatus.classList.toggle('is-success', kind === 'is-success');
}

function setProcessStatus(message, kind = '') {
  el.processStatus.textContent = message;
  el.processStatus.classList.toggle('is-success', kind === 'is-success');
}

function showProcessError(message) {
  el.processError.textContent = message;
  el.processError.hidden = false;
}

function clearProcessError() {
  el.processError.textContent = '';
  el.processError.hidden = true;
}

}
