import { initLanguage } from '../shared/lang.js';
import { makeIcon } from '../shared/icons.js';
import { isActiveView } from '../shared/nav-guard.js';
import { bindFilePicker, setToolState } from '../shared/tool-ui.js';
import { registerDestination, bindOutputAction } from '../shared/handoff.js';
import { bindScenarioBar } from '../shared/scenario-bar.js';
import {
  MAX_PDF_BYTES,
  MAX_PDF_PAGES,
  PdfToolError,
  inspectPdf,
  pdfDownloadName,
  sanitizePdfBase,
} from '../shared/pdf-tools.js';
import { runPdfOperation, runPdfWorkerTask } from '../shared/pdf-worker.js';
import {
  createCanvas,
  downloadPdfBytes,
  formatPdfBytes,
  pdfErrorMessage,
  plural,
  renderThumbnailGrid,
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
  pageGrid: $('pageGrid'),
  pagesStatus: $('pagesStatus'),
  selectedCount: $('selectedCount'),
  rotateBtn: $('rotateBtn'),
  deleteBtn: $('deleteBtn'),
  extractBtn: $('extractBtn'),
  undoBtn: $('undoBtn'),
  resetBtn: $('resetBtn'),
  exportBtn: $('exportBtn'),
  processStatus: $('processStatus'),
  processError: $('processError'),
  resultEmpty: $('resultEmpty'),
  resultBody: $('resultBody'),
  resultBadge: $('resultBadge'),
  resultName: $('resultName'),
  resultMeta: $('resultMeta'),
  downloadBtn: $('downloadBtn'),
  continueSplit: $('continueSplit'),
  continueMerge: $('continueMerge'),
  clearAll: $('clearAll'),
};
const pageBody = el.dropzone.closest('body');
const state = {
  file: null,
  info: null,
  plan: [],
  tiles: new Map(),
  selected: new Set(),
  history: [],
  result: null,
  busy: false,
  generation: 0,
  nextKey: 1,
  previewController: null,
};
let dragState = null;

const showSelected = bindFilePicker(el.fileInput, el.dropzone, addFiles, {
  blocked: () => state.busy,
  limits: t(
    `Один PDF до ${MAX_PDF_BYTES / 1024 ** 2} МиБ и ${MAX_PDF_PAGES} страниц.`,
    `One PDF up to ${MAX_PDF_BYTES / 1024 ** 2} MiB and ${MAX_PDF_PAGES} pages.`,
  ),
});

init();

function init() {
  el.pageGrid.addEventListener('dragstart', onDragStart);
  el.pageGrid.addEventListener('dragover', onDragOver);
  el.pageGrid.addEventListener('drop', onDrop);
  el.pageGrid.addEventListener('dragend', onDragEnd);
  el.pageGrid.addEventListener('change', (event) => {
    const input = event.target.closest('input[data-key]');
    if (!input) return;
    const key = Number(input.dataset.key);
    if (input.checked) state.selected.add(key);
    else state.selected.delete(key);
    updateToolbar();
    invalidateResult();
  });
  el.pageGrid.addEventListener('click', onPageAction);
  el.rotateBtn.addEventListener('click', () => rotateKeys([...state.selected], 90));
  el.deleteBtn.addEventListener('click', () => deleteKeys([...state.selected]));
  el.extractBtn.addEventListener('click', extractSelected);
  el.undoBtn.addEventListener('click', undo);
  el.resetBtn.addEventListener('click', resetRotations);
  el.exportBtn.addEventListener('click', exportAll);
  el.downloadBtn.addEventListener('click', () => {
    if (state.result) downloadPdfBytes(state.result.bytes, state.result.filename);
  });
  el.clearAll.addEventListener('click', () => {
    clearAll();
    el.fileInput.focus();
  });
  bindOutputAction(el.continueSplit, getOutputs, showProcessError);
  bindOutputAction(el.continueMerge, getOutputs, showProcessError);
  registerDestination(pageBody, {
    hasInputs: () => Boolean(state.file),
    busy: () => state.busy,
    canAdd: false,
    report: (text) => setStatus(el.fileStatus, text, 'is-error'),
    acceptInputs: (files) => addFiles(files, { replace: true }),
  });
  bindScenarioBar(pageBody, { toolId: 'organize-pdf', getOutputs });
  initLanguage();
  render();
}

function getOutputs() {
  if (!state.result) return [];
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

async function addFiles(files, { replace = false } = {}) {
  if (state.busy) return;
  const file = files[0];
  if (!file) return;
  if (!replace && state.file) {
    setStatus(el.fileStatus, t(
      'Здесь уже открыт PDF. Сначала начните заново.',
      'A PDF is already open. Start over to choose another one.',
    ), 'is-error');
    return;
  }
  const generation = state.generation;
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
    state.plan = Array.from({ length: info.pageCount }, (_, index) => ({
      sourceIndex: index,
      rotation: 0,
      key: state.nextKey++,
    }));
    state.selected.clear();
    state.history = [];
    state.result = null;
    setStatus(el.fileStatus, t(
      `Открыт PDF: ${info.pageCount} ${plural(info.pageCount, 'страница', 'страницы', 'страниц')}, ${formatPdfBytes(file.size, false)}.`,
      `PDF opened: ${info.pageCount} ${info.pageCount === 1 ? 'page' : 'pages'}, ${formatPdfBytes(file.size, true)}.`,
    ), 'is-success');
    render();
    await buildTiles();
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

function snapshot() {
  return state.plan.map((item) => ({ ...item }));
}

function pushHistory() {
  state.history.push(snapshot());
  if (state.history.length > 40) state.history.shift();
}

function rotationLabel(rotation) {
  return rotation ? ` · ${rotation}°` : '';
}

function makeTile(item) {
  const tile = document.createElement('figure');
  tile.className = 'pdf-page pdf-page--editable';
  tile.dataset.key = String(item.key);
  const frame = document.createElement('div');
  frame.className = 'pdf-page__frame';
  frame.draggable = true;
  const canvas = createCanvas(220);
  frame.append(canvas);
  const number = document.createElement('figcaption');
  number.className = 'pdf-page__number';
  const text = document.createElement('span');
  text.className = 'pdf-page__order';
  const pageIndex = document.createElement('span');
  pageIndex.className = 'pdf-page__index';
  pageIndex.textContent = '1';
  const checkLabel = document.createElement('label');
  checkLabel.className = 'pdf-page__check';
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.dataset.key = String(item.key);
  checkLabel.append(checkbox);
  text.append(pageIndex, checkLabel);
  number.append(text);
  const actions = document.createElement('div');
  actions.className = 'pdf-page__actions';
  const action = (icon, label, actionName) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'icon-button icon-button--small';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.dataset.action = actionName;
    button.dataset.key = String(item.key);
    button.append(makeIcon(icon));
    return button;
  };
  actions.append(
    action('icon-rotate-left', t('Повернуть влево', 'Rotate left'), 'rotate-left'),
    action('icon-rotate', t('Повернуть вправо', 'Rotate right'), 'rotate-right'),
    action('icon-arrow-up', t('Переместить раньше', 'Move earlier'), 'move-left'),
    action('icon-arrow-down', t('Переместить позже', 'Move later'), 'move-right'),
    action('icon-trash', t('Удалить страницу', 'Delete page'), 'delete'),
  );
  tile.append(frame, number, actions);
  return { tile, canvas, number };
}

async function buildTiles() {
  state.previewController?.abort();
  state.previewController = new AbortController();
  state.tiles.clear();
  el.pageGrid.replaceChildren();
  el.pagesStatus.hidden = false;
  el.pagesStatus.textContent = t('Показываем страницы…', 'Loading page previews…');
  for (const item of state.plan) {
    const built = makeTile(item);
    state.tiles.set(item.key, built);
    el.pageGrid.append(built.tile);
  }
  applyRotations();
  updateToolbar();

  const pages = state.plan.map((item) => ({
    pageNumber: item.sourceIndex + 1,
    key: item.key,
  }));
  renderThumbnailGrid({
    blob: state.file,
    pages,
    container: el.pageGrid,
    maxSide: 220,
    signal: state.previewController.signal,
    makeTile: (page) => {
      const tile = state.tiles.get(page.key);
      if (tile) return { tile: tile.tile, canvas: tile.canvas };
      const fallback = document.createElement('div');
      fallback.hidden = true;
      return { tile: fallback, canvas: document.createElement('canvas') };
    },
    onRendered: (page) => {
      const tile = state.tiles.get(page.key);
      if (tile) applyRotationTo(page.key);
    },
  }).then(() => {
    if (state.previewController?.signal.aborted) return;
    el.pagesStatus.hidden = true;
  }).catch((error) => {
    if (state.previewController?.signal.aborted) return;
    el.pagesStatus.textContent = pdfErrorMessage(error, IS_EN);
  });
}

function applyRotationTo(key) {
  const item = state.plan.find((entry) => entry.key === key);
  const tile = state.tiles.get(key);
  if (!item || !tile) return;
  const rotation = ((item.rotation % 360) + 360) % 360;
  const swap = rotation % 180 !== 0;
  const scale = swap && tile.canvas.width > tile.canvas.height
    ? tile.canvas.height / tile.canvas.width
    : swap
      ? Math.min(tile.canvas.width / tile.canvas.height, 1)
      : 1;
  tile.canvas.style.transform = rotation
    ? `rotate(${rotation}deg) scale(${scale})`
    : '';
  tile.tile.dataset.rotation = String(rotation);
  const check = tile.number.querySelector('input');
  const pageNumber = state.plan.findIndex((entry) => entry.key === key) + 1;
  const indexLabel = tile.number.querySelector('.pdf-page__index');
  if (indexLabel) indexLabel.textContent = String(pageNumber);
  check?.setAttribute('aria-label', t(
    `Выбрать страницу ${pageNumber}${rotationLabel(rotation)}`,
    `Select page ${pageNumber}${rotationLabel(rotation)}`,
  ));
}

function applyRotations() {
  for (const item of state.plan) applyRotationTo(item.key);
}

function onPageAction(event) {
  const button = event.target.closest('button[data-action]');
  if (!button || state.busy) return;
  const key = Number(button.dataset.key);
  const action = button.dataset.action;
  if (action === 'rotate-left') rotateKeys([key], -90);
  if (action === 'rotate-right') rotateKeys([key], 90);
  if (action === 'move-left') moveKey(key, -1);
  if (action === 'move-right') moveKey(key, 1);
  if (action === 'delete') deleteKeys([key]);
}

function rotateKeys(keys, delta) {
  if (!keys.length || state.busy) return;
  pushHistory();
  for (const item of state.plan) {
    if (keys.includes(item.key)) item.rotation = ((item.rotation + delta) % 360 + 360) % 360;
  }
  applyRotations();
  invalidateResult();
}

function deleteKeys(keys) {
  if (!keys.length || state.busy) return;
  state.previewController?.abort();
  if (keys.length >= state.plan.length) {
    showProcessError(t(
      'Нельзя удалить все страницы. Оставьте хотя бы одну или начните заново.',
      'Cannot delete every page. Keep at least one or start over.',
    ));
    return;
  }
  pushHistory();
  state.plan = state.plan.filter((item) => !keys.includes(item.key));
  for (const key of keys) {
    state.tiles.get(key)?.tile.remove();
    state.tiles.delete(key);
    state.selected.delete(key);
  }
  invalidateResult();
  updateToolbar();
}

function moveKey(key, delta) {
  const index = state.plan.findIndex((item) => item.key === key);
  const next = index + delta;
  if (index < 0 || next < 0 || next >= state.plan.length) return;
  state.previewController?.abort();
  pushHistory();
  const [item] = state.plan.splice(index, 1);
  state.plan.splice(next, 0, item);
  orderTiles();
  invalidateResult();
  updateToolbar();
}

function orderTiles() {
  for (const item of state.plan) {
    const tile = state.tiles.get(item.key);
    if (tile) el.pageGrid.append(tile.tile);
  }
  applyRotations();
}

function onDragStart(event) {
  const frame = event.target.closest('.pdf-page__frame');
  const tile = frame?.closest('.pdf-page');
  const key = tile ? Number(tile.dataset.key) : NaN;
  if (!tile || !Number.isFinite(key) || state.busy) {
    event.preventDefault();
    return;
  }
  dragState = { key, tile, committed: false };
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', String(key));
  // Paint the drag image before dimming the original tile.
  requestAnimationFrame(() => tile.classList.add('is-dragging'));
}

function onDragOver(event) {
  if (!dragState) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  const target = event.target.closest('.pdf-page');
  if (!target || target === dragState.tile) return;
  const rect = target.getBoundingClientRect();
  const after = event.clientX > rect.left + rect.width / 2;
  if (after) {
    if (target.nextElementSibling !== dragState.tile) target.after(dragState.tile);
  } else if (target.previousElementSibling !== dragState.tile) {
    target.before(dragState.tile);
  }
}

function commitDragOrder() {
  if (!dragState) return;
  const order = [...el.pageGrid.querySelectorAll('.pdf-page')].map((tile) => Number(tile.dataset.key));
  const before = state.plan.map((item) => item.key);
  const changed = order.length === before.length && order.some((key, index) => key !== before[index]);
  dragState.committed = true;
  if (!changed) return;
  pushHistory();
  state.previewController?.abort();
  const byKey = new Map(state.plan.map((item) => [item.key, item]));
  const next = order.map((key) => byKey.get(key)).filter(Boolean);
  if (next.length !== state.plan.length) {
    orderTiles();
    return;
  }
  state.plan = next;
  orderTiles();
  invalidateResult();
  updateToolbar();
}

function onDrop(event) {
  if (!dragState) return;
  event.preventDefault();
  commitDragOrder();
}

function onDragEnd() {
  if (!dragState) return;
  if (!dragState.committed) orderTiles();
  dragState.tile.classList.remove('is-dragging');
  dragState = null;
}

function resetRotations() {
  if (state.busy || !state.plan.length) return;
  pushHistory();
  for (const item of state.plan) item.rotation = 0;
  applyRotations();
  invalidateResult();
}

function undo() {
  if (state.busy || !state.history.length) return;
  state.plan = state.history.pop();
  state.selected.clear();
  invalidateResult();
  buildTiles();
}

function onSelectionToolbar() {
  return [...state.selected].filter((key) => state.plan.some((item) => item.key === key));
}

function updateToolbar() {
  const selected = onSelectionToolbar();
  el.selectedCount.textContent = t(
    `Выбрано: ${selected.length} из ${state.plan.length}`,
    `Selected: ${selected.length} of ${state.plan.length}`,
  );
  el.rotateBtn.disabled = !selected.length || state.busy;
  el.deleteBtn.disabled = !selected.length || state.busy;
  el.extractBtn.disabled = !selected.length || state.busy || !state.file;
  el.undoBtn.disabled = !state.history.length || state.busy;
  el.resetBtn.disabled = !state.plan.length || state.busy;
  el.exportBtn.disabled = !state.plan.length || state.busy;
  el.exportBtn.hidden = state.busy;
  el.clearAll.disabled = state.busy;
  setToolState(el.dropzone, {
    hasFile: Boolean(state.file),
    processing: state.busy,
    success: Boolean(state.result),
    error: !el.fileErrors.hidden || !el.processError.hidden || state.plan.length === 0,
  });
}

function invalidateResult() {
  state.result = null;
  clearProcessError();
  setStatus(el.processStatus, '');
  updateResult();
  updateToolbar();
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
  el.resultMeta.textContent = t(
    `${result.pages} ${plural(result.pages, 'страница', 'страницы', 'страниц')} · ${formatPdfBytes(result.sizeBytes, false)}`,
    `${result.pages} ${result.pages === 1 ? 'page' : 'pages'} · ${formatPdfBytes(result.sizeBytes, true)}`,
  );
  el.continueSplit.hidden = false;
  el.continueMerge.hidden = false;
}

function render() {
  showSelected(Boolean(state.file));
  updateToolbar();
  updateResult();
}

async function exportPlan(plan, { extract = false } = {}) {
  if (!state.file || state.busy) return;
  state.busy = true;
  state.result = null;
  state.selected.clear();
  clearProcessError();
  setStatus(el.processStatus, extract ? t('Извлекаем страницы…', 'Extracting pages…') : t('Собираем PDF…', 'Building the PDF…'));
  render();
  try {
    const bytes = new Uint8Array(await state.file.arrayBuffer());
    const result = await runPdfOperation(extract ? 'extract' : 'organize', () =>
      runPdfWorkerTask('organize', {
        bytes,
        plan: plan.map(({ sourceIndex, rotation }) => ({ sourceIndex, rotation })),
      }));
    const info = await inspectPdf(result.bytes);
    if (info.pageCount !== result.pageCount) throw new PdfToolError('broken');
    const base = sanitizePdfBase(state.file.name, 'document');
    const filename = pdfDownloadName(base, extract ? '-selected' : '-pages');
    state.result = {
      bytes: result.bytes,
      blob: new Blob([result.bytes], { type: 'application/pdf' }),
      filename,
      pages: result.pageCount,
      sizeBytes: result.bytes.byteLength,
    };
    setStatus(el.processStatus, t(
      `PDF готов: ${result.pageCount} ${plural(result.pageCount, 'страница', 'страницы', 'страниц')}, ${formatPdfBytes(result.bytes.byteLength, false)}.`,
      `PDF ready: ${result.pageCount} ${result.pageCount === 1 ? 'page' : 'pages'}, ${formatPdfBytes(result.bytes.byteLength, true)}.`,
    ), 'is-success');
    if (extract) downloadPdfBytes(state.result.bytes, filename);
  } catch (error) {
    state.result = null;
    setStatus(el.processStatus, '');
    showProcessError(pdfErrorMessage(error, IS_EN));
  } finally {
    state.busy = false;
    render();
    if (!extract && state.result) el.downloadBtn.focus();
  }
}

function extractSelected() {
  const selected = onSelectionToolbar();
  if (!selected.length) return;
  exportPlan(state.plan.filter((item) => selected.includes(item.key)), { extract: true });
}

function exportAll() {
  exportPlan(state.plan);
}

function clearAll() {
  state.generation += 1;
  state.previewController?.abort();
  state.previewController = null;
  state.file = null;
  state.info = null;
  state.plan = [];
  state.tiles.clear();
  state.selected.clear();
  state.history = [];
  state.result = null;
  state.busy = false;
  el.fileInput.value = '';
  el.pageGrid.replaceChildren();
  el.pagesStatus.hidden = true;
  el.fileErrors.replaceChildren();
  el.fileErrors.hidden = true;
  setStatus(el.fileStatus, '');
  setStatus(el.processStatus, '');
  clearProcessError();
  render();
}

}
