import { initLanguage } from '../shared/lang.js';
import { makeIcon, setIcon } from '../shared/icons.js';
import { initMirrorAction } from '../shared/mobile-action.js';
import { PAPER_NAMES } from '../pechat-na-a4/lib/layout.js';
import {
  MAX_FILE_BYTES,
  MAX_FILES,
  MAX_IMAGE_PIXELS,
  ImageToolError,
  closeSource,
  decodeImageBlob,
  formatDecimal,
  formatFileSize,
  formatMegabytes,
  makeThumbnail,
  nextFrame,
  parseDecimal,
  plural,
  renderImageBlob,
  triggerDownload,
} from '../shared/image-tools.js';
import {
  buildPhotoPdf,
  pageOrientationFor,
  pageSizeMm,
} from '../shared/photo-pdf.js';
import {
  startJob,
  updateJob,
  failJob,
  interruptJob,
  getJob,
  clearJob,
  saveQueue,
  loadQueue,
  clearQueue,
  finishJob,
} from '../shared/jobs.js';
import { isActiveView } from '../shared/nav-guard.js';
import { bindAdvancedSettings, bindFilePicker, photoQueueRow, revealSettingError, setToolState } from '../shared/tool-ui.js';
import { registerDestination, bindOutputAction } from '../shared/handoff.js';
import { bindScenarioBar } from '../shared/scenario-bar.js';

if (isActiveView(import.meta.url)) {

const IS_EN = String(document.documentElement.lang || 'ru')
  .toLowerCase()
  .startsWith('en');
const t = (ru, en) => (IS_EN ? en : ru);
const MAX_PDF_LIMIT_MB = 100;
const PRESET_PDF_LIMIT_MB = 2;

// Set while the document is unloading, so a cancelled build is recorded as
// "interrupted" instead of a real failure.
let unloading = false;

class UserError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'UserError';
    this.code = code;
  }
}

class StaleBuild extends Error {}

const $ = (id) => document.getElementById(id);

const el = {
  fileInput: $('fileInput'),
  dropzone: $('dropzone'),
  exampleBtn: $('exampleBtn'),
  clearAll: $('clearAll'),
  fileStatus: $('fileStatus'),
  fileErrors: $('fileErrors'),
  queue: $('queue'),
  weightLimit: $('weightLimit'),
  paperSummary: $('photoPaperSummary'),
  limitWrap: $('limitWrap'),
  weightError: $('weightError'),
  weightHelp: $('weightHelp'),
  resultBadge: $('resultBadge'),
  pageCountOut: $('pageCountOut'),
  pageCountSub: $('pageCountSub'),
  formatOut: $('formatOut'),
  formatSub: $('formatSub'),
  weightOut: $('weightOut'),
  weightSub: $('weightSub'),
  summaryOut: $('summaryOut'),
  summarySub: $('summarySub'),
  resultEmpty: $('resultEmpty'),
  pagePreview: $('pagePreview'),
  downloadBtn: $('downloadBtn'),
  downloadLabel: $('downloadLabel'),
  pdfStatus: $('pdfStatus'),
  pdfError: $('pdfError'),
  mobileDownloadBtn: $('mobileDownloadBtn'),
  mobileDownloadLabel: $('mobileDownloadLabel'),
  mobilePdfStatus: $('mobilePdfStatus'),
  continueMerge: $('continueMerge'),
  continueSplit: $('continueSplit'),
  continueOrganize: $('continueOrganize'),
  paperInputs: document.querySelectorAll('input[name="paper"]'),
  weightModeInputs: document.querySelectorAll('input[name="weightMode"]'),
};

// Keep the body this page owns: nav.js may have swapped document.body while a
// thumbnail decode was still finishing.
const pageBody = el.dropzone.closest('body');

initMirrorAction(el.downloadBtn, el.mobileDownloadBtn, {
  label: el.downloadLabel,
  mirrorLabel: el.mobileDownloadLabel,
  status: el.pdfStatus,
  mirrorStatus: el.mobilePdfStatus,
});

const state = {
  items: [],
  errors: [],
  result: null,
  busy: null,
  buildToken: 0,
  buildTimer: 0,
  nextId: 1,
  exampleLoaded: false,
  generation: 0,
  reserved: 0,
  dragId: null,
  dropTarget: null,
  queueSaveTimer: 0,
  jobId: '',
};

const showSelected = bindFilePicker(el.fileInput, el.dropzone, addFiles, {
  deviceSize: { kind: 'image', maxBytes: MAX_FILE_BYTES },
  limits: t(
    `JPG, PNG или WebP. До ${MAX_FILES} фото, каждое до ${MAX_FILE_BYTES / 1024 ** 2} МиБ и ${MAX_IMAGE_PIXELS / 1e6} Мп.`,
    `JPG, PNG or WebP. Up to ${MAX_FILES} photos, each up to ${MAX_FILE_BYTES / 1024 ** 2} MiB and ${MAX_IMAGE_PIXELS / 1e6} MP.`,
  ),
});

init();

function init() {
  initLanguage();
  bindAdvancedSettings(pageBody);
  el.exampleBtn.addEventListener('click', loadExample);
  el.clearAll.addEventListener('click', () => {
    clearAll();
    el.fileInput.focus();
  });
  el.downloadBtn.addEventListener('click', handleDownload);


  document.querySelectorAll('input[name="weightMode"]').forEach((input) => {
    input.addEventListener('change', () => {
      updateLimitVisibility();
      invalidateResult();
    });
  });
  el.weightLimit.addEventListener('input', invalidateResult);
  document.querySelectorAll('input[name="paper"]').forEach((input) => {
    input.addEventListener('change', invalidateResult);
  });

  el.queue.addEventListener('click', onQueueAction);
  el.queue.addEventListener('dragstart', onQueueDragStart);
  el.queue.addEventListener('dragover', onQueueDragOver);
  el.queue.addEventListener('dragleave', onQueueDragLeave);
  el.queue.addEventListener('drop', onQueueDrop);
  el.queue.addEventListener('dragend', onQueueDragEnd);

  updateLimitVisibility();
  render();
  clearPdfError();

  window.addEventListener('pagehide', () => {
    unloading = true;
    if (state.busy === 'build') interruptJob(state.jobId);
  });

  bindOutputAction(el.continueMerge, getPdfOutputs, showPdfError);
  bindOutputAction(el.continueSplit, getPdfOutputs, showPdfError);
  bindOutputAction(el.continueOrganize, getPdfOutputs, showPdfError);
  bindScenarioBar(pageBody, { toolId: 'photos-to-pdf', getOutputs: getPdfOutputs });
  restoreInterruptedJob().finally(() => registerDestination(pageBody, {
    hasInputs: () => state.items.length > 0,
    busy: () => Boolean(state.busy || state.reserved),
    report: text => setFileStatus(text, 'is-error'),
    acceptInputs: (files, { mode }) => addFiles(files, { temporary: true, replace: mode === 'replace' }),
  }));
}

async function restoreInterruptedJob() {
  const job = getJob();
  if (!job || job.tool !== 'photo-pdf' || job.status === 'running') return;
  if (state.items.length) return;
  const records = await loadQueue('photo-pdf');
  if (!records) return;

  const generation = state.generation;
  const added = [];
  for (const record of records) {
    if (generation !== state.generation) return;
    const blob = record.blob instanceof Blob ? record.blob : null;
    if (!blob) continue;
    try {
      const decoded = await decodeImageBlob(blob, { allowWebp: true });
      let thumb = '';
      try {
        thumb = makeThumbnail(decoded.source, decoded.widthPx, decoded.heightPx);
      } finally {
        closeSource(decoded.source);
      }
      added.push({
        name: record.name || t('фотография', 'photo'),
        blob,
        widthPx: decoded.widthPx,
        heightPx: decoded.heightPx,
        rotation: Number(record.rotation) || 0,
        thumb,
        kind: 'file',
        sizeBytes: blob.size,
      });
    } catch {
      /* Unreadable leftovers are simply dropped. */
    }
  }
  if (generation !== state.generation || !added.length) return;

  const restored = added.slice(0, MAX_FILES);
  for (const item of restored) {
    item.id = state.nextId;
    state.nextId += 1;
  }
  state.items.push(...restored);
  state.exampleLoaded = false;
  updateFileStatus();
  render();
  renderErrors();
  invalidateResult();
  setPdfStatus(
    t(
      'Фотографии восстановлены — нажмите «Создать PDF».',
      'The photos are back — press Create PDF.',
    ),
    'is-success',
  );
}

function imageErrorText(error) {
  if (error instanceof ImageToolError) {
    if (error.code === 'format') {
      return t(
        'неподдерживаемый формат. Выберите JPG, PNG или WebP',
        'unsupported format. Choose JPG, PNG or WebP',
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
  }
  return t(
    'не удалось прочитать файл. Выберите другой JPG, PNG или WebP',
    'the file could not be read. Choose another JPG, PNG or WebP',
  );
}

async function addFiles(files, { temporary = false, replace = false } = {}) {
  const generation = state.generation;
  const room = MAX_FILES - (replace ? 0 : state.items.length) - state.reserved;
  if (room <= 0) {
    state.errors = [
      t(
        `Уже добавлено ${MAX_FILES} файлов — это предел. Удалите часть фотографий.`,
        `There are already ${MAX_FILES} files, which is the limit. Remove some photos.`,
      ),
    ];
    renderErrors();
    return;
  }

  const accepted = files.slice(0, room);
  const skipped = files.length - accepted.length;
  state.reserved += accepted.length;
  state.errors = [];
  clearPdfError();
  renderErrors();
  setFileStatus(t('Читаем файлы…', 'Reading files…'));

  let completed = 0;
  const added = [];
  try {
    for (const file of accepted) {
      if (generation !== state.generation) return;
      try {
        if (file.size > MAX_FILE_BYTES) {
          throw new UserError(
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
          temporary,
          widthPx: decoded.widthPx,
          heightPx: decoded.heightPx,
          rotation: 0,
          thumb,
          kind: 'file',
          sizeBytes: file.size,
        });
      } catch (error) {
        if (generation !== state.generation) return;
        const message =
          error instanceof UserError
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
    if (replace && added.length) state.items = [];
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
    if (added.length) invalidateResult();
    scheduleQueueSave();
  } finally {
    if (generation === state.generation) {
      state.reserved = Math.max(0, state.reserved - accepted.length);
      updateDownloadState();
    }
  }
}

async function loadExample() {
  const generation = state.generation;
  if (MAX_FILES - state.items.length - state.reserved < 3) {
    state.errors = [
      t(
        `Для примера нужно место ещё для 3 фотографий. Удалите часть файлов, чтобы всего было не больше ${MAX_FILES}.`,
        `The example needs room for 3 more photos. Remove some files so the total is at most ${MAX_FILES}.`,
      ),
    ];
    renderErrors();
    return;
  }
  state.reserved += 3;
  state.errors = [];
  state.exampleLoaded = true;
  renderErrors();
  setFileStatus(t('Готовим встроенный пример…', 'Preparing the built-in example…'));
  const examples = [
    { width: 1500, height: 1000, kind: 'landscape', title: t('ПРИМЕР · ГОРОД', 'EXAMPLE · CITY') },
    { width: 900, height: 1350, kind: 'portrait', title: t('ПРИМЕР · ЛИСТ', 'EXAMPLE · LEAF') },
    { width: 1200, height: 1200, kind: 'square', title: t('ПРИМЕР · КВАДРАТ', 'EXAMPLE · SQUARE') },
  ];

  try {
    const blobs = [];
    const added = [];
    for (const config of examples) {
      if (generation !== state.generation) return;
      const canvas = document.createElement('canvas');
      canvas.width = config.width;
      canvas.height = config.height;
      const ctx = canvas.getContext('2d', { alpha: config.kind === 'square' });
      if (!ctx) throw new Error('canvas');
      if (config.kind !== 'square') {
        ctx.fillStyle = '#f5f0e3';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      drawExample(ctx, config);
      const type = config.kind === 'square' ? 'image/png' : 'image/jpeg';
      const blob = await new Promise((resolve) =>
        canvas.toBlob(resolve, type, 0.9),
      );
      if (generation !== state.generation) return;
      if (blob) blobs.push({ blob, name: config.title, type });
    }
    await nextFrame();
    if (generation !== state.generation) return;

    for (const example of blobs) {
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
        rotation: 0,
        thumb,
        kind: 'example',
        sizeBytes: example.blob.size,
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
        'Открыт демонстрационный набор: три примера с разными пропорциями.',
        'The demo set is open: three examples with different proportions.',
      ),
      'is-success',
    );
    render();
    renderErrors();
    invalidateResult();
    scheduleQueueSave();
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
      updateDownloadState();
    }
  }
}

function drawExample(ctx, { width, height, kind, title }) {
  const scale = Math.min(width, height);
  ctx.fillStyle = '#2149c9';
  if (kind === 'landscape') {
    ctx.fillRect(0, height * 0.58, width, height * 0.42);
    ctx.fillStyle = '#e6b83d';
    ctx.fillRect(width * 0.08, height * 0.12, width * 0.24, width * 0.24);
  } else if (kind === 'portrait') {
    ctx.fillStyle = '#0c6550';
    ctx.beginPath();
    ctx.arc(width * 0.74, height * 0.32, width * 0.28, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#2149c9';
    ctx.fillRect(0, height * 0.7, width, height * 0.3);
  } else {
    ctx.fillStyle = 'rgba(33, 73, 201, 0.88)';
    ctx.beginPath();
    ctx.arc(width / 2, height / 2, width * 0.36, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(12, 101, 80, 0.9)';
    ctx.fillRect(width * 0.56, height * 0.56, width * 0.3, width * 0.3);
  }

  ctx.fillStyle = '#101b33';
  ctx.font = `700 ${Math.round(scale * 0.075)}px Georgia, serif`;
  ctx.textBaseline = 'top';
  ctx.fillText(title, width * 0.07, height * 0.07, width * 0.84);
  ctx.font = `600 ${Math.round(scale * 0.032)}px "Segoe UI", system-ui, sans-serif`;
  ctx.fillStyle = 'rgba(16, 27, 51, 0.72)';
  ctx.fillText(
    t('миниServices · фото в PDF', 'miniServices · photos to PDF'),
    width * 0.07,
    height * 0.86,
    width * 0.86,
  );
}

function render() {
  renderQueue();
  renderPreview();
  updateStats();
}

function renderQueue() {
  el.queue.replaceChildren();
  showSelected(Boolean(state.items.length));
  if (!state.items.length) return;

  state.items.forEach((item, index) => {
    const grip = document.createElement('span');
    grip.className = 'queue-item__grip';
    grip.setAttribute('aria-hidden', 'true');
    grip.setAttribute('title', t('Перетащите, чтобы изменить порядок', 'Drag to reorder'));
    grip.draggable = true;
    grip.textContent = '⠿';

    const detail =
      `${item.widthPx} × ${item.heightPx} px` +
      (item.sizeBytes ? ` · ${formatFileSize(item.sizeBytes, IS_EN ? 'en' : 'ru')}` : '') +
      (item.kind === 'example' ? t(' · пример', ' · example') : '');
    const { row, actions } = photoQueueRow(item, detail, { grip, rotation: item.rotation });
    actions.append(
      iconButton(
        'up',
        'icon-arrow-up',
        t(`Переместить выше: ${item.name}`, `Move up: ${item.name}`),
        t('Выше', 'Move up'),
        index === 0,
      ),
      iconButton(
        'down',
        'icon-arrow-down',
        t(`Переместить ниже: ${item.name}`, `Move down: ${item.name}`),
        t('Ниже', 'Move down'),
        index === state.items.length - 1,
      ),
      iconButton(
        'rotate',
        'icon-rotate',
        t(`Повернуть на 90°: ${item.name}`, `Rotate 90°: ${item.name}`),
        t('Повернуть', 'Rotate 90°'),
        false,
      ),
      iconButton(
        'remove',
        'icon-trash',
        t(`Удалить файл: ${item.name}`, `Remove file: ${item.name}`),
        t('Удалить', 'Remove'),
        false,
        true,
      ),
    );

    el.queue.append(row);
  });
}

function iconButton(action, iconId, label, tip, disabled, danger = false) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `icon-button${danger ? ' icon-button--danger' : ''}`;
  button.dataset.action = action;
  button.dataset.tip = tip;
  button.setAttribute('aria-label', label);
  button.disabled = disabled;
  button.append(makeIcon(iconId));
  return button;
}

function focusAction(itemId, action) {
  const row = el.queue.querySelector(`.queue-item[data-id="${itemId}"]`);
  if (!row) return false;
  const button = row.querySelector(`button[data-action="${action}"]`);
  if (!button || button.disabled) return false;
  button.focus();
  return true;
}

function updateFileStatus() {
  if (!state.items.length) {
    setFileStatus('');
    return;
  }
  setFileStatus(
    t(
      `Фотографий в списке: ${state.items.length}. Перетащите карточку за ⠿ или используйте стрелки, чтобы изменить порядок.`,
      `Photos in the list: ${state.items.length}. Drag a card by ⠿ or use the arrows to change the order.`,
    ),
    'is-success',
  );
}

function onQueueAction(event) {
  const button = event.target.closest('button[data-action]');
  if (!button || button.disabled) return;
  const row = button.closest('.queue-item');
  const id = Number(row?.dataset.id);
  const index = state.items.findIndex((item) => item.id === id);
  if (index < 0) return;
  const action = button.dataset.action;
  let focus = null;

  if (action === 'up' && index > 0) {
    [state.items[index - 1], state.items[index]] = [
      state.items[index],
      state.items[index - 1],
    ];
    focus = { id, action: 'up' };
  } else if (action === 'down' && index < state.items.length - 1) {
    [state.items[index + 1], state.items[index]] = [
      state.items[index],
      state.items[index + 1],
    ];
    focus = { id, action: 'down' };
  } else if (action === 'rotate') {
    state.items[index].rotation = (state.items[index].rotation + 90) % 360;
    focus = { id, action: 'rotate' };
  } else if (action === 'remove') {
    state.items.splice(index, 1);
    if (!state.items.length) state.exampleLoaded = false;
    const neighbor = state.items[index] || state.items[index - 1];
    focus = neighbor ? { id: neighbor.id, action: 'remove' } : { input: true };
  } else {
    return;
  }

  render();
  updateFileStatus();
  if (focus?.input) {
    el.fileInput.focus();
  } else if (focus && !focusAction(focus.id, focus.action)) {
    if (action === 'up' || action === 'down') {
      focusAction(focus.id, action === 'up' ? 'down' : 'up');
    } else if (action === 'remove') {
      el.fileInput.focus();
    }
  }
  invalidateResult();
  scheduleQueueSave();
}

function onQueueDragStart(event) {
  const grip =
    event.target instanceof Element
      ? event.target.closest('.queue-item__grip')
      : null;
  const row = grip?.closest('.queue-item');
  if (!grip || !row) {
    event.preventDefault();
    return;
  }
  const id = Number(row.dataset.id);
  if (!Number.isFinite(id)) return;
  state.dragId = id;
  row.classList.add('is-dragging');
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
    try {
      event.dataTransfer.setData('text/plain', String(id));
      event.dataTransfer.setDragImage(row, 24, 24);
    } catch {
      /* Custom drag data and images are optional for reordering. */
    }
  }
}

function dropTargetFromEvent(event) {
  const row =
    event.target instanceof Element ? event.target.closest('.queue-item') : null;
  if (!row || row.dataset.id === String(state.dragId)) return null;
  const rect = row.getBoundingClientRect();
  return {
    id: Number(row.dataset.id),
    after: event.clientY > rect.top + rect.height / 2,
  };
}

function clearDropMarks() {
  el.queue
    .querySelectorAll('.is-drop-before, .is-drop-after')
    .forEach((row) => row.classList.remove('is-drop-before', 'is-drop-after'));
}

function onQueueDragOver(event) {
  if (state.dragId === null) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  const target = dropTargetFromEvent(event);
  clearDropMarks();
  state.dropTarget = target;
  if (!target) return;
  const row = el.queue.querySelector(`.queue-item[data-id="${target.id}"]`);
  if (row) row.classList.add(target.after ? 'is-drop-after' : 'is-drop-before');
}

function onQueueDragLeave(event) {
  if (state.dragId === null) return;
  if (event.relatedTarget && el.queue.contains(event.relatedTarget)) return;
  clearDropMarks();
  state.dropTarget = null;
}

function onQueueDragEnd() {
  finishQueueDrag();
}

function onQueueDrop(event) {
  if (state.dragId === null) return;
  event.preventDefault();
  const target = state.dropTarget || dropTargetFromEvent(event);
  const dragId = state.dragId;
  finishQueueDrag();
  if (!target) return;

  const from = state.items.findIndex((item) => item.id === dragId);
  const to = state.items.findIndex((item) => item.id === target.id);
  if (from < 0 || to < 0) return;

  let insert = target.after ? to + 1 : to;
  if (from < insert) insert -= 1;
  if (insert === from) return;

  const [moved] = state.items.splice(from, 1);
  state.items.splice(insert, 0, moved);
  render();
  updateFileStatus();
  invalidateResult();
  scheduleQueueSave();

  const row = el.queue.querySelector(`.queue-item[data-id="${moved.id}"]`);
  if (row) {
    row.classList.add('is-dropped');
    window.setTimeout(() => row.classList.remove('is-dropped'), 450);
  }
}

function finishQueueDrag() {
  el.queue
    .querySelectorAll('.is-dragging')
    .forEach((row) => row.classList.remove('is-dragging'));
  clearDropMarks();
  state.dragId = null;
  state.dropTarget = null;
}

function renderPreview() {
  el.pagePreview.replaceChildren();
  if (!state.items.length) {
    el.pagePreview.hidden = true;
    el.resultEmpty.hidden = false;
    return;
  }

  el.pagePreview.hidden = false;
  el.resultEmpty.hidden = true;
  const paper = selectedPaper();
  const paperName = PAPER_NAMES[paper];

  state.items.forEach((item, index) => {
    const orientation = pageOrientationFor(
      item.rotation % 180 === 0 ? item.widthPx : item.heightPx,
      item.rotation % 180 === 0 ? item.heightPx : item.widthPx,
    );
    const page = pageSizeMm(paper, orientation);
    const card = document.createElement('div');
    card.className = 'page-card';

    const frame = document.createElement('div');
    frame.className = 'page-card__frame';
    frame.style.aspectRatio = `${page.widthMm} / ${page.heightMm}`;
    const img = document.createElement('img');
    img.src = item.thumb;
    img.alt = '';
    img.style.transform = `rotate(${item.rotation}deg)`;
    frame.append(img);

    const meta = document.createElement('div');
    meta.className = 'page-card__meta';
    const pageNo = document.createElement('strong');
    pageNo.textContent = t(`Стр. ${index + 1}`, `Page ${index + 1}`);
    const orientationLabel = document.createElement('span');
    orientationLabel.textContent =
      `${paperName} · ${orientation === 'portrait' ? t('книжная', 'portrait') : t('альбомная', 'landscape')}`;
    meta.append(pageNo, orientationLabel);

    card.append(frame, meta);
    el.pagePreview.append(card);
  });
}

function updateStats() {
  if (!state.items.length) {
    el.pageCountOut.textContent = '—';
    el.pageCountSub.textContent = t('по одной на фото', 'one per photo');
    el.formatOut.textContent = '—';
    el.formatSub.textContent = t('A4, A3 или US Letter', 'A4, A3 or US Letter');
    el.weightOut.textContent = '—';
    el.weightSub.textContent = t('фактический файл', 'actual file');
    el.summaryOut.textContent = t(
      'Добавьте фотографии — покажем страницы и вес PDF.',
      'Add photos to see the pages and PDF size.',
    );
    el.summarySub.textContent = t(
      'Нажмите «Создать PDF», чтобы собрать файл.',
      'Press “Create PDF” to build the file.',
    );
    el.resultBadge.textContent = t('Локально', 'Local');
    return;
  }

  const paper = selectedPaper();
  const paperName = PAPER_NAMES[paper];
  el.pageCountOut.textContent = String(state.items.length);
  el.pageCountSub.textContent = t('по одной на фото', 'one per photo');
  el.formatOut.textContent = paperName;
  el.formatSub.textContent = t('ориентация по фото', 'orientation follows photo');
  el.summaryOut.textContent = t(
    `${state.items.length} ${photoWord(state.items.length)} · ${paperName}`,
    `${state.items.length} ${photoWord(state.items.length)} · ${paperName}`,
  );

  if (state.result) {
    el.weightOut.textContent = formatMegabytes(state.result.bytes.length, IS_EN ? 'en' : 'ru');
    el.weightSub.textContent = t('фактический файл', 'actual file');
    el.summarySub.textContent = t(
      `PDF готов: ${state.items.length} стр., вес ${formatMegabytes(
        state.result.bytes.length,
        'ru',
      )}.`,
      `PDF ready: ${state.items.length} ${pageWord(state.items.length)}, ${formatMegabytes(
        state.result.bytes.length,
        'en',
      )}.`,
    );
    el.resultBadge.textContent = t('PDF готов', 'PDF ready');
  } else {
    el.weightOut.textContent = '—';
    el.weightSub.textContent = t('по кнопке «Создать PDF»', 'after “Create PDF”');
    el.summarySub.textContent = t(
      'Нажмите «Создать PDF» — покажем вес и число страниц перед скачиванием.',
      'Press “Create PDF” to see the size and page count before downloading.',
    );
    el.resultBadge.textContent = state.busy ? t('Готовим', 'Preparing') : t('Локально', 'Local');
  }
}

function photoWord(count) {
  if (IS_EN) return count === 1 ? 'photo' : 'photos';
  return plural(count, 'фото', 'фото', 'фото');
}

function pageWord(count) {
  if (IS_EN) return count === 1 ? 'page' : 'pages';
  return plural(count, 'страница', 'страницы', 'страниц');
}

// Reads the checked radio from this page's own inputs. Querying document
// would pick up whichever tool is currently visible after client-side
// navigation, while this page may still be building a PDF in the background.
function checkedValue(inputs, fallback) {
  for (const input of inputs) {
    if (input.checked) return input.value;
  }
  return fallback;
}

function selectedPaper() {
  return checkedValue(el.paperInputs, 'a4');
}

function weightMode() {
  return checkedValue(el.weightModeInputs, 'none');
}

function readLimitBytes() {
  if (weightMode() === 'none') return null;
  const mb = weightMode() === 'preset' ? PRESET_PDF_LIMIT_MB : parseDecimal(el.weightLimit.value);
  if (!Number.isFinite(mb) || mb <= 0) {
    return Number.NaN;
  }
  return Math.round(mb * 1_000_000);
}

function updateLimitVisibility() {
  el.weightHelp.hidden = weightMode() === 'none';
  el.limitWrap.hidden = weightMode() !== 'limit';
}

function validate() {
  clearWeightError();
  if (!state.items.length) return false;
  if (weightMode() !== 'limit') return true;

  const mb = parseDecimal(el.weightLimit.value);
  if (!Number.isFinite(mb) || mb <= 0) {
    showWeightError(
      t(
        'Введите предел больше нуля, например 2 (МБ).',
        'Enter a limit above zero, for example 2 (MB).',
      ),
    );
    return false;
  }
  if (mb > MAX_PDF_LIMIT_MB) {
    showWeightError(
      t(
        `Предел не может быть больше ${MAX_PDF_LIMIT_MB} МБ.`,
        `The limit cannot be above ${MAX_PDF_LIMIT_MB} MB.`,
      ),
    );
    return false;
  }
  return true;
}

function settingsValid() {
  if (!state.items.length) return false;
  if (weightMode() !== 'limit') return true;
  const mb = parseDecimal(el.weightLimit.value);
  return Number.isFinite(mb) && mb > 0 && mb <= MAX_PDF_LIMIT_MB;
}

function showWeightError(message) {
  el.weightError.textContent = message;
  el.weightError.hidden = false;
  el.weightLimit.setAttribute('aria-invalid', 'true');
  revealSettingError(el.weightLimit);
}

function clearWeightError() {
  el.weightError.textContent = '';
  el.weightError.hidden = true;
  el.weightLimit.removeAttribute('aria-invalid');
}

function scheduleQueueSave() {
  window.clearTimeout(state.queueSaveTimer);
  state.queueSaveTimer = window.setTimeout(() => {
    state.queueSaveTimer = 0;
    if (!state.items.length) {
      clearQueue();
      return;
    }
    saveQueue(state.items, 'photo-pdf');
  }, 300);
}

function invalidateResult() {
  const hadResult = Boolean(state.result);
  const wasBuilding = state.busy === 'build';
  window.clearTimeout(state.buildTimer);
  state.buildToken += 1;
  state.busy = null;
  state.result = null;
  if (wasBuilding) {
    clearJob(state.jobId);
    clearQueue();
  }
  clearPdfError();
  renderPreview();
  updateStats();
  updateDownloadState();

  if (!state.items.length) {
    setPdfStatus('');
    return;
  }

  if (!validate()) {
    setPdfStatus(
      t(
        'Исправьте параметры, чтобы собрать PDF.',
        'Fix the settings to build the PDF.',
      ),
    );
    return;
  }

  setPdfStatus(
    hadResult
      ? t(
          'Настройки изменились. Создайте PDF заново.',
          'The settings changed. Build the PDF again.',
        )
      : '',
  );
}

async function runBuild(token) {
  if (token !== state.buildToken) return;
  const limit = readLimitBytes();
  const paper = selectedPaper();
  const items = state.items.map((item) => ({ ...item }));

  state.busy = 'build';
  clearPdfError();
  setPdfStatus(t('Готовим результат…', 'Preparing the result…'));
  state.jobId = startJob({
    tool: 'photo-pdf',
    route: location.pathname,
    detail: t(`Фотографий: ${items.length}`, `${items.length} photos`),
  });
  window.clearTimeout(state.queueSaveTimer);
  state.queueSaveTimer = 0;
  saveQueue(items, 'photo-pdf');
  updateStats();
  updateDownloadState();

  try {
    const result = await createPdf(items, paper, limit, token);
    if (token !== state.buildToken) return;
    state.result = result;
    finishJob(state.jobId);
    clearQueue();
    setPdfStatus(
      t(
        `PDF готов: ${result.pages} ${plural(result.pages, 'страница', 'страницы', 'страниц')}, ${formatMegabytes(
          result.bytes.length,
          'ru',
        )}.`,
        `PDF ready: ${result.pages} ${pageWord(result.pages)}, ${formatMegabytes(
          result.bytes.length,
          'en',
        )}.`,
      ),
      'is-success',
    );
    updateStats();
    updateDownloadState();
  } catch (error) {
    if (token !== state.buildToken || error instanceof StaleBuild) return;
    state.result = null;
    const message =
      error instanceof UserError
        ? error.message
        : t(
            'Не удалось собрать PDF. Проверьте файлы и попробуйте ещё раз.',
            'The PDF could not be built. Check the files and try again.',
          );
    showPdfError(message);
    setPdfStatus('');
    if (!unloading) failJob(state.jobId);
    updateStats();
    updateDownloadState();
  } finally {
    if (token === state.buildToken) {
      state.busy = null;
      updateStats();
      updateDownloadState();
    }
  }
}

async function createPdf(items, paper, limit, token) {
  const files = [];
  const attempts =
    limit === null
      ? [{ maxSide: 2600, quality: 0.9 }]
      : [
          { maxSide: 2600, quality: 0.9 },
          { maxSide: 2200, quality: 0.8 },
          { maxSide: 1900, quality: 0.72 },
          { maxSide: 1600, quality: 0.64 },
          { maxSide: 1300, quality: 0.56 },
          { maxSide: 1100, quality: 0.5 },
          { maxSide: 900, quality: 0.44 },
          { maxSide: 720, quality: 0.4 },
          { maxSide: 560, quality: 0.36 },
          { maxSide: 440, quality: 0.33 },
          { maxSide: 320, quality: 0.3 },
        ];

  for (let attempt = 0; attempt < attempts.length; attempt += 1) {
    const settings = attempts[attempt];
    const photos = [];

    for (let index = 0; index < items.length; index += 1) {
      if (token !== state.buildToken) throw new StaleBuild();
      const item = items[index];
      const rendered = await renderImageBlob(item.blob, {
        allowWebp: true,
        rotation: item.rotation,
        maxSide: settings.maxSide,
        format: 'jpeg',
        quality: settings.quality,
      });
      photos.push({
        jpeg: {
          bytes: rendered.bytes,
          widthPx: rendered.widthPx,
          heightPx: rendered.heightPx,
        },
      });
      setPdfStatus(t(
        `Подготовлено фото: ${index + 1} из ${items.length}.`,
        `Photos prepared: ${index + 1} of ${items.length}.`,
      ));
      updateJob(state.jobId, null);
      if (index % 3 === 2) await nextFrame();
    }

    if (token !== state.buildToken) throw new StaleBuild();
    setPdfStatus(
      t(
        `Собираем PDF: попытка ${attempt + 1} из ${attempts.length}…`,
        `Building the PDF: attempt ${attempt + 1} of ${attempts.length}…`,
      ),
    );

    const bytes = buildPhotoPdf({
      photos,
      paper,
      marginMm: 10,
      title: t('Фото в PDF — miniServices', 'Photos to PDF — miniServices'),
    });

    if (limit === null || bytes.length <= limit) {
      return {
        bytes,
        blob: new Blob([bytes], { type: 'application/pdf' }),
        pages: items.length,
        filename:
          limit === null
            ? t(`foto-v-pdf-${items.length}.pdf`, `photos-to-pdf-${items.length}.pdf`)
            : t(`foto-v-pdf-${items.length}.pdf`, `photos-to-pdf-${items.length}.pdf`),
      };
    }
  }

  throw new UserError(
    'limit',
    t(
      `Даже при минимальном качестве PDF больше ${formatLimit(
        limit,
      )}. Увеличьте предел веса или удалите часть страниц — фотографии останутся в списке.`,
      `Even at the minimum quality the PDF is larger than ${formatLimit(
        limit,
      )}. Raise the limit or remove some pages; the photos stay in the list.`,
    ),
  );
}

function formatLimit(limit) {
  const mb = limit / 1_000_000;
  return `${formatDecimal(mb, IS_EN ? 'en' : 'ru', mb < 0.01 ? 4 : 2)} ${t(
    'МБ',
    'MB',
  )}`;
}

function getPdfOutputs() {
  return state.result ? [{
    blob: state.result.blob,
    filename: state.result.filename,
    kind: 'pdf',
    mime: 'application/pdf',
    metadata: { pageCount: state.result.pages },
  }] : [];
}

function updateDownloadState() {
  const hasResult = Boolean(state.result);
  for (const link of [el.continueMerge, el.continueSplit, el.continueOrganize]) {
    if (link) link.hidden = !hasResult || state.busy === 'build';
  }
  const limit = readLimitBytes();
  el.paperSummary.textContent = [PAPER_NAMES[selectedPaper()], limit ? formatLimit(limit) : ''].filter(Boolean).join(' · ');
  setToolState(el.dropzone, {
    hasFile: state.items.length, processing: state.busy || state.reserved,
    success: state.result, error: state.errors.length || !el.pdfError.hidden || (state.items.length && !settingsValid()),
  });
  const building = state.busy === 'build';
  el.downloadBtn.classList.toggle('is-busy', building);
  el.downloadBtn.setAttribute('aria-busy', building ? 'true' : 'false');

  const valid = settingsValid();
  if (building) {
    el.downloadBtn.disabled = true;
    el.downloadLabel.textContent = t('Создаём PDF…', 'Building PDF…');
    el.downloadBtn.dataset.tip = el.downloadLabel.textContent;
    setIcon(el.downloadBtn, 'icon-play');
    return;
  }
  if (!valid) {
    el.downloadBtn.disabled = true;
    el.downloadLabel.textContent = t('Создать PDF', 'Create PDF');
    el.downloadBtn.dataset.tip = el.downloadLabel.textContent;
    setIcon(el.downloadBtn, 'icon-play');
    return;
  }
  if (state.result) {
    el.downloadBtn.disabled = false;
    el.downloadLabel.textContent = t('Скачать PDF', 'Download PDF');
    el.downloadBtn.dataset.tip = el.downloadLabel.textContent;
    setIcon(el.downloadBtn, 'icon-download');
    return;
  }
  const failed = !el.pdfError.hidden;
  el.downloadBtn.disabled = false;
  el.downloadLabel.textContent = failed
    ? t('Повторить сборку', 'Try building again')
    : t('Создать PDF', 'Create PDF');
  el.downloadBtn.dataset.tip = el.downloadLabel.textContent;
  setIcon(el.downloadBtn, failed ? 'icon-rotate' : 'icon-play');
}

function handleDownload() {
  if (state.busy === 'build') return;
  if (!state.items.length || !validate()) return;

  if (state.result) {
    triggerDownload(state.result.blob, state.result.filename);
    return;
  }

  window.clearTimeout(state.buildTimer);
  state.buildToken += 1;
  const token = state.buildToken;
  runBuild(token);
}

function clearAll() {
  state.generation += 1;
  state.reserved = 0;
  state.buildToken += 1;
  window.clearTimeout(state.buildTimer);
  window.clearTimeout(state.queueSaveTimer);
  state.queueSaveTimer = 0;
  state.items = [];
  state.errors = [];
  state.result = null;
  state.busy = null;
  state.exampleLoaded = false;
  el.fileInput.value = '';
  el.queue.replaceChildren();
  el.pagePreview.replaceChildren();
  renderErrors();
  clearPdfError();
  clearWeightError();
  setFileStatus('');
  setPdfStatus('');
  clearJob(state.jobId);
  clearQueue();
  render();
  updateDownloadState();
}

function renderErrors() {
  updateDownloadState();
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
  el.fileStatus.classList.toggle('is-error', kind === 'is-error');
}

function setPdfStatus(message, kind = '') {
  el.pdfStatus.textContent = message;
  el.pdfStatus.classList.toggle('is-success', kind === 'is-success');
  el.pdfStatus.classList.toggle('is-error', kind === 'is-error');
}

function showPdfError(message) {
  el.pdfError.textContent = message;
  el.pdfError.hidden = false;
}

function clearPdfError() {
  el.pdfError.textContent = '';
  el.pdfError.hidden = true;
}

}
