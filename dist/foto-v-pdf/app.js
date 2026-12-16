import { initLanguage } from '../shared/lang.js';
import { makeIcon } from '../shared/icons.js';
import {
  MAX_FILE_BYTES,
  MAX_FILES,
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
import { buildPhotoPdf } from '../shared/photo-pdf.js';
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
import { bindFilePicker, setToolState } from '../shared/tool-ui.js';
import { registerDestination, bindOutputAction } from '../shared/handoff.js';
import { registerResultAction } from '../shared/files-action.js';

if (isActiveView(import.meta.url)) {

const jobRoute = location.pathname + location.search;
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
  clearAll: $('clearAll'),
  queue: $('queue'),
  photoCount: $('photoCount'),
  fileStatus: $('fileStatus'),
  fileErrors: $('fileErrors'),
  editor: $('photoEditor'),
  paperSelect: $('paperSelect'),
  weightSelect: $('weightSelect'),
  weightLimit: $('weightLimit'),
  limitWrap: $('limitWrap'),
  weightError: $('weightError'),
  weightHelp: $('weightHelp'),
  buildBtn: $('buildBtn'),
  buildLabel: $('buildLabel'),
  buildProgress: $('buildProgress'),
  buildStage: $('buildStage'),
  buildProgressBar: $('buildProgressBar'),
  buildCount: $('buildCount'),
  cancelBuild: $('cancelBuild'),
  pdfError: $('pdfError'),
  result: $('photoResult'),
  resultTitle: $('resultTitle'),
  resultFile: $('resultFile'),
  resultMeta: $('resultMeta'),
  nextError: $('nextError'),
  downloadBtn: $('downloadBtn'),
  editResult: $('editResult'),
  startOver: $('startOver'),
  continueCompress: $('continueCompress'),
  continueSign: $('continueSign'),
  continueMerge: $('continueMerge'),
};

// Keep the body this page owns: nav.js may have swapped document.body while a
// thumbnail decode was still finishing.
const pageBody = el.dropzone.closest('body');

const state = {
  items: [],
  errors: [],
  result: null,
  view: 'edit',
  busy: null,
  buildToken: 0,
  nextId: 1,
  generation: 0,
  reserved: 0,
  dragId: null,
  dropTarget: null,
  queueSaveTimer: 0,
  jobId: '',
};

const showSelected = bindFilePicker(el.fileInput, el.dropzone, addFiles, {
  deviceSize: { kind: 'image', maxBytes: MAX_FILE_BYTES },
});

init();

function init() {
  registerResultAction(getPdfOutputs, {
    rename([filename]) { state.result.filename = filename; render(); },
  });
  initLanguage();
  el.clearAll.addEventListener('click', () => {
    clearAll();
    el.fileInput.focus();
  });
  el.buildBtn.addEventListener('click', handleBuild);
  el.downloadBtn.addEventListener('click', handleDownload);
  el.editResult.addEventListener('click', showEditor);
  el.startOver.addEventListener('click', () => {
    clearAll();
    el.fileInput.focus();
  });
  el.cancelBuild.addEventListener('click', cancelBuild);

  el.paperSelect.addEventListener('change', invalidateResult);
  el.weightSelect.addEventListener('change', () => {
    updateLimitVisibility();
    invalidateResult();
  });
  el.weightLimit.addEventListener('input', invalidateResult);

  el.queue.addEventListener('click', onQueueAction);
  el.queue.addEventListener('dragstart', onQueueDragStart);
  el.queue.addEventListener('dragover', onQueueDragOver);
  el.queue.addEventListener('dragleave', onQueueDragLeave);
  el.queue.addEventListener('drop', onQueueDrop);
  el.queue.addEventListener('dragend', onQueueDragEnd);

  el.editor.addEventListener('dragover', (event) => {
    if (!Array.from(event.dataTransfer?.types || []).includes('Files')) return;
    if (state.busy || state.reserved) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  });
  el.editor.addEventListener('drop', (event) => {
    if (!Array.from(event.dataTransfer?.types || []).includes('Files')) return;
    if (state.busy || state.reserved) return;
    event.preventDefault();
    const files = event.dataTransfer?.files;
    if (files?.length) addFiles(Array.from(files));
  });

  updateLimitVisibility();
  render();

  window.addEventListener('pagehide', () => {
    unloading = true;
    if (state.busy === 'build') interruptJob(state.jobId);
  });

  bindOutputAction(el.continueCompress, getPdfOutputs, showNextError);
  bindOutputAction(el.continueSign, getPdfOutputs, showNextError);
  bindOutputAction(el.continueMerge, getPdfOutputs, showNextError);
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
  invalidateResult();
  setFileStatus(
    t('Фотографии восстановлены.', 'Photos restored.'),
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

    renderErrors();
    invalidateResult();
    setFileStatus('');
    scheduleQueueSave();
  } finally {
    if (generation === state.generation) {
      state.reserved = Math.max(0, state.reserved - accepted.length);
      updateActions();
    }
  }
}

function render({ focusResult = false } = {}) {
  renderQueue();
  updateCount();
  const showingResult = Boolean(state.result) && state.view === 'result';
  el.result.hidden = !showingResult;
  el.editor.hidden = showingResult;
  if (showingResult) {
    clearNextError();
    el.resultFile.textContent = state.result.filename;
    el.resultMeta.textContent = t(
      `${state.result.pages} ${pageWord(state.result.pages)} · ${formatMegabytes(state.result.bytes.length, 'ru')}`,
      `${state.result.pages} ${pageWord(state.result.pages)} · ${formatMegabytes(state.result.bytes.length, 'en')}`,
    );
    for (const link of [el.continueCompress, el.continueSign, el.continueMerge]) {
      if (link) link.hidden = false;
    }
    if (focusResult) el.resultTitle.focus();
  }
  updateActions();
}

function renderQueue() {
  el.queue.replaceChildren();
  showSelected(Boolean(state.items.length));
  if (!state.items.length) return;

  const building = state.busy === 'build';
  state.items.forEach((item, index) => {
    const tile = document.createElement('div');
    tile.className = 'queue-item photo-tile';
    tile.dataset.id = String(item.id);
    tile.setAttribute('role', 'group');
    tile.draggable = !building;
    tile.title = item.name;
    tile.setAttribute(
      'aria-label',
      t(`Фото ${index + 1}: ${item.name}`, `Photo ${index + 1}: ${item.name}`),
    );

    const thumb = document.createElement('div');
    thumb.className = 'photo-tile__thumb';
    const image = document.createElement('img');
    image.src = item.thumb;
    image.alt = '';
    image.draggable = false;
    image.style.transform = `rotate(${item.rotation}deg)`;
    const number = document.createElement('span');
    number.className = 'photo-tile__number';
    number.textContent = String(index + 1);
    thumb.append(image, number);

    const actions = document.createElement('div');
    actions.className = 'photo-tile__actions';
    actions.append(
      iconButton(
        'up',
        'icon-arrow-up',
        t(`Переместить выше: ${item.name}`, `Move up: ${item.name}`),
        t('Выше', 'Move up'),
        building || index === 0,
      ),
      iconButton(
        'down',
        'icon-arrow-down',
        t(`Переместить ниже: ${item.name}`, `Move down: ${item.name}`),
        t('Ниже', 'Move down'),
        building || index === state.items.length - 1,
      ),
      iconButton(
        'rotate',
        'icon-rotate',
        t(`Повернуть на 90°: ${item.name}`, `Rotate 90°: ${item.name}`),
        t('Повернуть', 'Rotate 90°'),
        building,
      ),
      iconButton(
        'remove',
        'icon-trash',
        t(`Удалить файл: ${item.name}`, `Remove file: ${item.name}`),
        t('Удалить', 'Remove'),
        building,
        true,
      ),
    );

    tile.append(thumb, actions);
    el.queue.append(tile);
  });

  if (!building) {
    const add = document.createElement('label');
    add.className = 'photo-add';
    add.htmlFor = 'fileInput';
    add.setAttribute('aria-label', t('Добавить фотографии', 'Add photos'));
    add.append(makeIcon('icon-folder-open'));
    const label = document.createElement('span');
    label.textContent = t('Добавить', 'Add photos');
    add.append(label);
    el.queue.append(add);
  }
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

function updateCount() {
  const count = state.items.length;
  el.photoCount.textContent = count
    ? t(
        `${count} ${plural(count, 'фотография', 'фотографии', 'фотографий')}`,
        `${count} ${count === 1 ? 'photo' : 'photos'}`,
      )
    : t('Фотографии', 'Photos');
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
    const neighbor = state.items[index] || state.items[index - 1];
    focus = neighbor ? { id: neighbor.id, action: 'remove' } : { input: true };
  } else {
    return;
  }

  invalidateResult();
  scheduleQueueSave();
  if (focus?.input) {
    el.fileInput.focus();
  } else if (focus && !focusAction(focus.id, focus.action)) {
    if (action === 'up' || action === 'down') {
      focusAction(focus.id, action === 'up' ? 'down' : 'up');
    } else if (action === 'remove') {
      el.fileInput.focus();
    }
  }
}

function onQueueDragStart(event) {
  if (event.target instanceof Element && event.target.closest('button')) {
    event.preventDefault();
    return;
  }
  const row =
    event.target instanceof Element ? event.target.closest('.queue-item') : null;
  if (!row) {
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
    after: event.clientX > rect.left + rect.width / 2,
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

function pageWord(count) {
  if (IS_EN) return count === 1 ? 'page' : 'pages';
  return plural(count, 'страница', 'страницы', 'страниц');
}

function selectedPaper() {
  return el.paperSelect?.value || 'a4';
}

function weightMode() {
  return el.weightSelect?.value || 'none';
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
  const mode = weightMode();
  el.weightHelp.hidden = mode === 'none';
  el.limitWrap.hidden = mode !== 'limit';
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
  el.limitWrap.hidden = false;
  el.weightLimit.focus();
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
  const wasBuilding = state.busy === 'build';
  state.buildToken += 1;
  state.busy = null;
  state.result = null;
  state.view = 'edit';
  if (wasBuilding) {
    clearJob(state.jobId);
    clearQueue();
  }
  clearPdfError();
  clearNextError();
  render();
}

function updateActions() {
  const building = state.busy === 'build';
  const valid = settingsValid();
  el.buildBtn.hidden = building;
  el.buildProgress.hidden = !building;
  el.buildBtn.setAttribute('aria-busy', building ? 'true' : 'false');
  el.buildBtn.disabled = building || state.reserved > 0 || !valid;
  el.buildLabel.textContent = state.result
    ? t('Собрать заново', 'Create again')
    : t('Создать PDF', 'Create PDF');
  el.fileInput.disabled = building || state.reserved > 0;
  el.clearAll.disabled = building;
  el.paperSelect.disabled = building;
  el.weightSelect.disabled = building;
  el.weightLimit.disabled = building;

  setToolState(el.dropzone, {
    hasFile: state.items.length,
    processing: state.busy || state.reserved,
    success: state.result,
    error: state.errors.length || !el.pdfError.hidden || (state.items.length > 0 && !valid),
  });
}

function updateProgress({ stage, done, total }) {
  el.buildProgress.hidden = false;
  el.buildStage.textContent = stage;
  el.buildProgressBar.max = Math.max(1, total);
  el.buildProgressBar.value = done;
  el.buildCount.textContent = t(
    `Обработано ${done} из ${total} фотографий`,
    `Processed ${done} of ${total} photos`,
  );
}

async function runBuild(token) {
  const limit = readLimitBytes();
  const paper = selectedPaper();
  const items = state.items.map((item) => ({ ...item }));

  state.result = null;
  state.view = 'edit';
  state.busy = 'build';
  clearPdfError();
  state.jobId = startJob({
    tool: 'photo-pdf',
    route: jobRoute,
  });
  window.clearTimeout(state.queueSaveTimer);
  state.queueSaveTimer = 0;
  saveQueue(items, 'photo-pdf');
  render();
  updateProgress({
    stage: t('Создаём PDF…', 'Creating PDF…'),
    done: 0,
    total: items.length,
  });

  try {
    const result = await createPdf(items, paper, limit, token);
    if (token !== state.buildToken) return;
    state.result = result;
    state.busy = null;
    state.view = 'result';
    state.errors = [];
    setFileStatus('');
    renderErrors();
    finishJob(state.jobId);
    clearQueue();
    render({ focusResult: true });
  } catch (error) {
    if (token !== state.buildToken || error instanceof StaleBuild) return;
    state.busy = null;
    state.result = null;
    state.view = 'edit';
    const message =
      error instanceof UserError
        ? error.message
        : t(
            'Не удалось собрать PDF. Попробуйте ещё раз.',
            'The PDF could not be built. Try again.',
          );
    showPdfError(message);
    if (!unloading) failJob(state.jobId);
    render();
    el.pdfError.focus();
  }
}

async function createPdf(items, paper, limit, token) {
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
    const stage = attempt === 0
      ? t('Готовим фотографии…', 'Preparing photos…')
      : t('Уменьшаем вес PDF…', 'Reducing the PDF size…');
    updateProgress({ stage, done: 0, total: items.length });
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
      updateProgress({ stage, done: index + 1, total: items.length });
      updateJob(state.jobId, null);
      if (index % 3 === 2) await nextFrame();
    }

    if (token !== state.buildToken) throw new StaleBuild();
    updateProgress({
      stage: t('Собираем PDF…', 'Building the PDF…'),
      done: items.length,
      total: items.length,
    });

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
        filename: t(`foto-v-pdf-${items.length}.pdf`, `photos-to-pdf-${items.length}.pdf`),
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

function handleBuild() {
  if (state.busy === 'build' || state.reserved) return;
  if (!state.items.length || !validate()) return;
  state.buildToken += 1;
  runBuild(state.buildToken);
}

function handleDownload() {
  if (state.result) {
    triggerDownload(state.result.blob, state.result.filename);
  }
}

function showEditor() {
  if (!state.items.length) return;
  state.view = 'edit';
  render();
  el.buildBtn.focus();
}

function cancelBuild() {
  if (state.busy !== 'build') return;
  state.buildToken += 1;
  state.busy = null;
  clearJob(state.jobId);
  clearPdfError();
  render();
  setFileStatus(t('Сборка отменена.', 'Build cancelled.'));
  el.buildBtn.focus();
}

function clearAll() {
  state.generation += 1;
  state.reserved = 0;
  state.buildToken += 1;
  window.clearTimeout(state.queueSaveTimer);
  state.queueSaveTimer = 0;
  state.items = [];
  state.errors = [];
  state.result = null;
  state.busy = null;
  state.view = 'edit';
  el.fileInput.value = '';
  el.fileInput.disabled = false;
  el.queue.replaceChildren();
  clearWeightError();
  clearPdfError();
  clearNextError();
  setFileStatus('');
  clearJob(state.jobId);
  clearQueue();
  renderErrors();
  render();
}

function renderErrors() {
  updateActions();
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

function showPdfError(message) {
  el.pdfError.textContent = message;
  el.pdfError.hidden = false;
}

function clearPdfError() {
  el.pdfError.textContent = '';
  el.pdfError.hidden = true;
}

function showNextError(message) {
  el.nextError.textContent = message;
  el.nextError.hidden = false;
}

function clearNextError() {
  el.nextError.textContent = '';
  el.nextError.hidden = true;
}

}
