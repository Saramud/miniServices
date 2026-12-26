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
} from '../shared/pdf-tools.js';
import { runPdfOperation } from '../shared/pdf-worker.js';
import { openPdfPreview } from '../shared/pdf-preview.js';
import {
  alphaBounds,
  dataUrlToBytes,
  inkAlpha,
  placementPdfRect,
  signedPdfName,
} from '../shared/sign-pdf.js';
import { pdfErrorMessage, plural, setStatus } from '../shared/pdf-ui.js';
import { PDFDocument } from '../shared/vendor/pdf/pdf-lib.esm.min.js';
import { triggerDownload } from '../shared/image-tools.js';

if (isActiveView(import.meta.url)) {

const IS_EN = String(document.documentElement.lang || 'ru').toLowerCase().startsWith('en');
const t = (ru, en) => (IS_EN ? en : ru);
const $ = (id) => document.getElementById(id);

const SIGNATURE_MAX_SIDE = 1200;
const SIGNATURE_CROP_PADDING = 4;

const el = {
  fileInput: $('fileInput'),
  dropzone: $('dropzone'),
  clearAll: $('clearAll'),
  fileStatus: $('fileStatus'),
  fileErrors: $('fileErrors'),
  signPad: $('signPad'),
  padWrap: $('signPadWrap'),
  placeBottomBtn: $('placeBottomBtn'),
  signColors: $('signColors'),
  signColorInput: $('signColorInput'),
  signClear: $('signClear'),
  signFileInput: $('signFileInput'),
  scaleRange: $('scaleRange'),
  scaleValue: $('scaleValue'),
  prevPage: $('prevPage'),
  nextPage: $('nextPage'),
  pageLabel: $('pageLabel'),
  undoBtn: $('undoBtn'),
  saveBtn: $('saveBtn'),
  processStatus: $('processStatus'),
  processError: $('processError'),
  previewStage: $('previewStage'),
  pageCanvas: $('pageCanvas'),
  overlay: $('overlay'),
  resultEmpty: $('resultEmpty'),
  resultBody: $('resultBody'),
  resultTitle: $('result-title'),
  resultBadge: $('resultBadge'),
  resultName: $('resultName'),
  resultMeta: $('resultMeta'),
  downloadBtn: $('downloadBtn'),
  continueMerge: $('continueMerge'),
  continueSplit: $('continueSplit'),
  continueOrganize: $('continueOrganize'),
  continueCompress: $('continueCompress'),
};
const pageBody = el.dropzone.closest('body');
const state = {
  file: null,
  info: null,
  preview: null,
  pageIndex: 0,
  placements: [],
  nextPlacement: 1,
  signatureDataUrl: '',
  signatureAspect: 600 / 240,
  signatureMask: null,
  strokes: [],
  inkColor: '#111111',
  selectedId: null,
  drag: null,
  resize: null,
  view: null,
  result: null,
  busy: false,
  generation: 0,
  renderToken: 0,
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
  initSignaturePad();
  initColorPalette();
  el.clearAll.addEventListener('click', () => {
    clearAll();
    el.fileInput.focus();
  });
  el.signClear.addEventListener('click', () => {
    clearSignature();
    state.placements = [];
    state.selectedId = null;
    invalidateResult();
    updateOverlay();
    render();
  });
  el.signFileInput.addEventListener('change', () => {
    const file = el.signFileInput.files?.[0];
    el.signFileInput.value = '';
    if (!file) return;
    loadSignatureFile(file);
  });
  el.scaleRange.addEventListener('input', () => {
    el.scaleValue.textContent = `${el.scaleRange.value}%`;
    if (state.selectedId) {
      const placement = state.placements.find((item) => item.id === state.selectedId);
      if (placement) {
        placement.widthRatio = Number(el.scaleRange.value) / 100;
        updateOverlay();
      }
    }
    invalidateResult();
    render();
  });
  el.prevPage.addEventListener('click', () => goPage(state.pageIndex - 1));
  el.nextPage.addEventListener('click', () => goPage(state.pageIndex + 1));
  el.undoBtn.addEventListener('click', () => {
    if (!state.placements.length || state.busy) return;
    state.placements.pop();
    state.selectedId = null;
    invalidateResult();
    updateOverlay();
    render();
  });
  el.saveBtn.addEventListener('click', saveSigned);
  el.placeBottomBtn.addEventListener('click', placeAtBottom);
  el.downloadBtn.addEventListener('click', () => {
    if (state.result) triggerDownload(state.result.blob, state.result.filename);
  });
  el.previewStage.addEventListener('click', placeSignature);
  el.overlay.addEventListener('pointerdown', startDrag);
  el.overlay.addEventListener('keydown', onPlacementKeydown);
  window.addEventListener('pointermove', moveDrag);
  window.addEventListener('pointerup', endDrag);
  bindOutputAction(el.continueMerge, getOutputs, showProcessError);
  bindOutputAction(el.continueSplit, getOutputs, showProcessError);
  bindOutputAction(el.continueOrganize, getOutputs, showProcessError);
  bindOutputAction(el.continueCompress, getOutputs, showProcessError);
  registerDestination(pageBody, {
    hasInputs: () => Boolean(state.file),
    busy: () => state.busy,
    canAdd: false,
    report: (text) => setStatus(el.fileStatus, text, 'is-error'),
    acceptInputs: (files) => addFile(files, { replace: true }),
  });
  registerResultAction(getOutputs, {
    rename([filename]) { state.result.filename = filename; render(); },
  });
  initLanguage();
  render();
}

function initSignaturePad() {
  const pad = el.signPad;
  const context = pad.getContext('2d');
  context.lineWidth = 3;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  let drawing = false;
  let points = [];

  const point = (event) => {
    const rect = pad.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * (pad.width / rect.width),
      y: (event.clientY - rect.top) * (pad.height / rect.height),
    };
  };
  pad.addEventListener('pointerdown', (event) => {
    if (event.button && event.button !== 0) return;
    // A fresh stroke replaces an uploaded image with a drawn signature.
    state.signatureMask = null;
    el.padWrap?.classList.add('has-ink');
    drawing = true;
    pad.setPointerCapture(event.pointerId);
    points = [point(event)];
    renderPad(points);
    event.preventDefault();
  });
  pad.addEventListener('pointermove', (event) => {
    if (!drawing) return;
    points.push(point(event));
    renderPad(points);
    event.preventDefault();
  });
  const finish = () => {
    if (!drawing) return;
    drawing = false;
    if (points.length) state.strokes.push(points);
    points = [];
    renderPad();
    updateSignatureSnapshot();
    invalidateResult();
    updateOverlay();
    render();
  };
  pad.addEventListener('pointerup', finish);
  pad.addEventListener('pointercancel', finish);
}

function syncInkColorControls(color) {
  const swatches = el.signColors ? [...el.signColors.querySelectorAll('[data-color]')] : [];
  for (const swatch of swatches) {
    swatch.setAttribute('aria-pressed', String(swatch.dataset.color.toLowerCase() === color.toLowerCase()));
  }
  if (el.signColorInput) {
    el.signColorInput.value = color;
    el.signColorInput.closest('.sign-color-custom')?.style.setProperty('--picked', color);
  }
}

function applyInkColor(color) {
  state.inkColor = color;
  syncInkColorControls(color);
  if (state.signatureMask || state.strokes.length) {
    renderPad();
    updateSignatureSnapshot();
    invalidateResult();
    updateOverlay();
    render();
  }
}

function initColorPalette() {
  syncInkColorControls(state.inkColor);
  if (!el.signColors) return;
  for (const swatch of el.signColors.querySelectorAll('[data-color]')) {
    swatch.addEventListener('click', () => applyInkColor(swatch.dataset.color));
  }
  el.signColorInput?.addEventListener('input', () => applyInkColor(el.signColorInput.value));
}

function drawStroke(context, points) {
  if (!points.length) return;
  context.strokeStyle = state.inkColor;
  context.fillStyle = state.inkColor;
  if (points.length === 1) {
    context.beginPath();
    context.arc(points[0].x, points[0].y, 1.5, 0, Math.PI * 2);
    context.fill();
    return;
  }
  context.beginPath();
  context.moveTo(points[0].x, points[0].y);
  for (let index = 1; index < points.length; index += 1) {
    context.lineTo(points[index].x, points[index].y);
  }
  context.stroke();
}

/** Re-renders the pad from vectors or the uploaded mask in the current ink colour. */
function renderPad(currentPoints = null) {
  const pad = el.signPad;
  const context = pad.getContext('2d');
  context.clearRect(0, 0, pad.width, pad.height);
  if (state.signatureMask) {
    const mask = state.signatureMask;
    const scale = Math.min(pad.width / mask.width, pad.height / mask.height);
    const width = mask.width * scale;
    const height = mask.height * scale;
    context.drawImage(
      tintedCanvas(mask, state.inkColor),
      (pad.width - width) / 2,
      (pad.height - height) / 2,
      width,
      height,
    );
    return;
  }
  for (const stroke of state.strokes) drawStroke(context, stroke);
  if (currentPoints) drawStroke(context, currentPoints);
}

function tintedCanvas(source, color) {
  const canvas = document.createElement('canvas');
  canvas.width = source.width;
  canvas.height = source.height;
  const context = canvas.getContext('2d');
  context.drawImage(source, 0, 0);
  context.globalCompositeOperation = 'source-in';
  context.fillStyle = color;
  context.fillRect(0, 0, canvas.width, canvas.height);
  return canvas;
}

/** Crops the painted pad to its visible bounds and stores a PNG for placement. */
function updateSignatureSnapshot() {
  const pad = el.signPad;
  const context = pad.getContext('2d');
  const image = context.getImageData(0, 0, pad.width, pad.height);
  const bounds = alphaBounds(image.data, pad.width, pad.height);
  if (!bounds) {
    state.signatureDataUrl = '';
    state.signatureAspect = pad.width / pad.height;
    syncPadHint();
    return;
  }
  const left = Math.max(0, bounds.left - SIGNATURE_CROP_PADDING);
  const top = Math.max(0, bounds.top - SIGNATURE_CROP_PADDING);
  const right = Math.min(pad.width, bounds.left + bounds.width + SIGNATURE_CROP_PADDING);
  const bottom = Math.min(pad.height, bounds.top + bounds.height + SIGNATURE_CROP_PADDING);
  const width = right - left;
  const height = bottom - top;
  const cropped = document.createElement('canvas');
  cropped.width = width;
  cropped.height = height;
  const croppedContext = cropped.getContext('2d');
  croppedContext.putImageData(image, -left, -top, left, top, width, height);
  state.signatureDataUrl = cropped.toDataURL('image/png');
  state.signatureAspect = width / height;
  syncPadHint();
}

/** The hint is a DOM overlay: it never enters the canvas or the exported PDF. */
function syncPadHint() {
  if (!el.padWrap) return;
  const hasInk = Boolean(state.signatureMask) || state.strokes.length > 0 || Boolean(state.signatureDataUrl);
  el.padWrap.classList.toggle('has-ink', hasInk);
}

function clearSignature() {
  state.strokes = [];
  state.signatureMask = null;
  state.signatureDataUrl = '';
  state.signatureAspect = el.signPad.width / el.signPad.height;
  renderPad();
  syncPadHint();
}

async function loadSignatureFile(file) {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, SIGNATURE_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const source = document.createElement('canvas');
    source.width = width;
    source.height = height;
    const sourceContext = source.getContext('2d', { willReadFrequently: true });
    sourceContext.drawImage(bitmap, 0, 0, width, height);
    bitmap.close?.();

    const image = sourceContext.getImageData(0, 0, width, height);
    for (let index = 0; index < image.data.length; index += 4) {
      const alpha = inkAlpha(
        image.data[index],
        image.data[index + 1],
        image.data[index + 2],
        image.data[index + 3],
      );
      image.data[index] = 255;
      image.data[index + 1] = 255;
      image.data[index + 2] = 255;
      image.data[index + 3] = alpha;
    }
    const bounds = alphaBounds(image.data, width, height);
    if (!bounds) throw new Error('empty-signature');

    const mask = document.createElement('canvas');
    mask.width = bounds.width;
    mask.height = bounds.height;
    mask.getContext('2d').putImageData(
      image,
      -bounds.left,
      -bounds.top,
      bounds.left,
      bounds.top,
      bounds.width,
      bounds.height,
    );

    state.signatureMask = mask;
    state.strokes = [];
    renderPad();
    updateSignatureSnapshot();
    invalidateResult();
    updateOverlay();
    render();
  } catch {
    showProcessError(t('Не удалось открыть изображение подписи.', 'The signature image could not be opened.'));
  }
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
    await state.preview?.destroy();
    state.preview = null;
    state.file = file;
    state.info = info;
    state.pageIndex = 0;
    state.placements = [];
    state.selectedId = null;
    state.result = null;
    state.preview = await openPdfPreview(file);
    if (generation !== state.generation) return;
    setStatus(el.fileStatus, t(
      `Открыт PDF: ${file.name} · ${info.pageCount} ${plural(info.pageCount, 'страница', 'страницы', 'страниц')}.`,
      `PDF opened: ${file.name} · ${info.pageCount} ${info.pageCount === 1 ? 'page' : 'pages'}.`,
    ), 'is-success');
    await renderPage();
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

function goPage(index) {
  if (!state.info || index < 0 || index >= state.info.pageCount || state.busy) return;
  state.pageIndex = index;
  state.selectedId = null;
  invalidateResult();
  renderPage();
  render();
}

async function renderPage() {
  if (!state.preview || !state.file) return;
  el.resultBadge.textContent = t('Показываем', 'Rendering');
  const token = ++state.renderToken;
  try {
    const size = await state.preview.renderPage(state.pageIndex + 1, el.pageCanvas, { maxSide: 1400 });
    if (token !== state.renderToken) return;
    state.view = size;
    el.pageLabel.textContent = t(`Страница ${state.pageIndex + 1} из ${state.info.pageCount}`, `Page ${state.pageIndex + 1} of ${state.info.pageCount}`);
    updateOverlay();
  } catch (error) {
    if (token !== state.renderToken) return;
    showProcessError(pdfErrorMessage(error, IS_EN));
  } finally {
    if (token === state.renderToken) render();
  }
}

function placementAspect() {
  return state.signatureAspect || el.signPad.width / el.signPad.height;
}

function placementSize(placement) {
  const widthRatio = placement.widthRatio;
  const heightRatio = widthRatio * (state.view.width / state.view.height) / placementAspect();
  return { widthRatio, heightRatio };
}

function positionPlacement(node, placement) {
  if (!state.view) return;
  const { widthRatio, heightRatio } = placementSize(placement);
  node.style.width = `${widthRatio * 100}%`;
  node.style.left = `${(placement.xRatio - widthRatio / 2) * 100}%`;
  node.style.top = `${(placement.yRatio - heightRatio / 2) * 100}%`;
}

function positionHandle(node, placement) {
  if (!state.view) return;
  const { widthRatio, heightRatio } = placementSize(placement);
  node.style.left = `${(placement.xRatio + widthRatio / 2) * 100}%`;
  node.style.top = `${(placement.yRatio + heightRatio / 2) * 100}%`;
}

function updateOverlay() {
  el.overlay.replaceChildren();
  if (!state.view || !state.signatureDataUrl) return;
  for (const placement of state.placements) {
    if (placement.pageIndex !== state.pageIndex) continue;
    const image = document.createElement('img');
    image.className = `sign-placement${placement.id === state.selectedId ? ' is-selected' : ''}`;
    image.src = state.signatureDataUrl;
    image.alt = '';
    image.dataset.id = String(placement.id);
    image.draggable = false;
    image.tabIndex = 0;
    image.setAttribute('role', 'button');
    image.setAttribute('aria-label', t('Подпись: переместить', 'Signature: move'));
    positionPlacement(image, placement);
    el.overlay.append(image);
    if (placement.id === state.selectedId) {
      const handle = document.createElement('span');
      handle.className = 'sign-placement__handle';
      handle.dataset.id = String(placement.id);
      handle.setAttribute('aria-hidden', 'true');
      positionHandle(handle, placement);
      el.overlay.append(handle);
    }
  }
}

function placeSignature(event) {
  if (!state.file || state.busy || event.target.closest('.sign-placement')) return;
  if (!state.signatureDataUrl) {
    showProcessError(t('Сначала нарисуйте или загрузите подпись.', 'Draw or upload a signature first.'));
    return;
  }
  const rect = el.pageCanvas.getBoundingClientRect();
  const xRatio = (event.clientX - rect.left) / rect.width;
  const yRatio = (event.clientY - rect.top) / rect.height;
  if (xRatio < 0 || xRatio > 1 || yRatio < 0 || yRatio > 1) return;
  const placement = {
    id: state.nextPlacement++,
    pageIndex: state.pageIndex,
    xRatio,
    yRatio,
    widthRatio: Number(el.scaleRange.value) / 100,
  };
  state.placements.push(placement);
  state.selectedId = placement.id;
  invalidateResult();
  updateOverlay();
  render();
}

/** Places the signature near the bottom-right corner of the current page. */
function placeAtBottom() {
  if (!state.file || state.busy || !state.signatureDataUrl || !state.view) return;
  const placement = {
    id: state.nextPlacement++,
    pageIndex: state.pageIndex,
    xRatio: 0.5,
    yRatio: 0.5,
    widthRatio: Number(el.scaleRange.value) / 100,
  };
  const { widthRatio, heightRatio } = placementSize(placement);
  const margin = 0.08;
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  placement.xRatio = clamp(1 - margin - widthRatio / 2, widthRatio / 2, 1 - widthRatio / 2);
  placement.yRatio = clamp(1 - margin - heightRatio / 2, heightRatio / 2, 1 - heightRatio / 2);
  state.placements.push(placement);
  state.selectedId = placement.id;
  invalidateResult();
  updateOverlay();
  render();
}

function onPlacementKeydown(event) {
  if (state.busy) return;
  const target = event.target instanceof Element ? event.target.closest('.sign-placement') : null;
  if (!target || !el.overlay.contains(target)) return;
  const placement = state.placements.find((item) => item.id === Number(target.dataset.id));
  if (!placement) return;
  if (event.key === 'Delete' || event.key === 'Backspace') {
    event.preventDefault();
    state.placements = state.placements.filter((item) => item.id !== placement.id);
    if (state.selectedId === placement.id) state.selectedId = null;
    invalidateResult();
    updateOverlay();
    render();
    return;
  }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    state.selectedId = placement.id;
    updateOverlay();
    el.overlay.querySelector(`.sign-placement[data-id="${placement.id}"]`)?.focus();
    return;
  }
  const step = event.shiftKey ? 0.0025 : 0.01;
  let dx = 0;
  let dy = 0;
  if (event.key === 'ArrowLeft') dx = -step;
  else if (event.key === 'ArrowRight') dx = step;
  else if (event.key === 'ArrowUp') dy = -step;
  else if (event.key === 'ArrowDown') dy = step;
  else return;
  event.preventDefault();
  const { widthRatio, heightRatio } = placementSize(placement);
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  placement.xRatio = clamp(placement.xRatio + dx, widthRatio / 2, 1 - widthRatio / 2);
  placement.yRatio = clamp(placement.yRatio + dy, heightRatio / 2, 1 - heightRatio / 2);
  state.selectedId = placement.id;
  invalidateResult();
  updateOverlay();
  render();
  el.overlay.querySelector(`.sign-placement[data-id="${placement.id}"]`)?.focus();
}

function startDrag(event) {
  if (state.busy || !state.view) return;
  const target = event.target.closest('.sign-placement__handle, .sign-placement');
  if (!target) return;
  const placement = state.placements.find((item) => item.id === Number(target.dataset.id));
  if (!placement) return;
  if (target.classList.contains('sign-placement__handle')) {
    const { heightRatio } = placementSize(placement);
    state.resize = {
      id: placement.id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: placement.widthRatio,
      left: placement.xRatio - placement.widthRatio / 2,
      top: placement.yRatio - heightRatio / 2,
    };
    state.drag = null;
  } else {
    state.drag = { id: placement.id, pointerId: event.pointerId };
    state.resize = null;
  }
  state.selectedId = placement.id;
  updateOverlay();
  event.preventDefault();
}

function moveDrag(event) {
  if (state.resize && event.pointerId === state.resize.pointerId) {
    const placement = state.placements.find((item) => item.id === state.resize.id);
    if (!placement) return;
    invalidateResult();
    const rect = el.pageCanvas.getBoundingClientRect();
    const min = Number(el.scaleRange.min) / 100;
    const max = Number(el.scaleRange.max) / 100;
    const byRight = 1 - state.resize.left;
    const byBottom = (1 - state.resize.top) * (state.view.height / state.view.width) * placementAspect();
    const limit = Math.max(min, Math.min(max, byRight, byBottom));
    const delta = (event.clientX - state.resize.startX) / rect.width;
    placement.widthRatio = Math.min(limit, Math.max(min, state.resize.startWidth + delta));
    const { heightRatio } = placementSize(placement);
    placement.xRatio = state.resize.left + placement.widthRatio / 2;
    placement.yRatio = state.resize.top + heightRatio / 2;
    const image = el.overlay.querySelector(`.sign-placement[data-id="${placement.id}"]`);
    if (image) positionPlacement(image, placement);
    const handle = el.overlay.querySelector(`.sign-placement__handle[data-id="${placement.id}"]`);
    if (handle) positionHandle(handle, placement);
    el.scaleRange.value = String(Math.round(placement.widthRatio * 100));
    el.scaleValue.textContent = `${el.scaleRange.value}%`;
    event.preventDefault();
    return;
  }
  if (!state.drag || event.pointerId !== state.drag.pointerId) return;
  const placement = state.placements.find((item) => item.id === state.drag.id);
  if (!placement) return;
  invalidateResult();
  const rect = el.pageCanvas.getBoundingClientRect();
  placement.xRatio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
  placement.yRatio = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
  const image = el.overlay.querySelector(`.sign-placement[data-id="${placement.id}"]`);
  if (image) positionPlacement(image, placement);
  const handle = el.overlay.querySelector(`.sign-placement__handle[data-id="${placement.id}"]`);
  if (handle) positionHandle(handle, placement);
  event.preventDefault();
}

function endDrag(event) {
  const active = state.drag?.pointerId === event.pointerId || state.resize?.pointerId === event.pointerId;
  if (!active) return;
  state.drag = null;
  state.resize = null;
  render();
}

/** Any edit to the signature or its placements makes a saved PDF stale. */
function invalidateResult() {
  if (!state.result) return;
  state.result = null;
  setStatus(el.processStatus, '');
}

function revealResult() {
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  el.resultBody.scrollIntoView({ block: 'nearest', behavior: reduce ? 'instant' : 'smooth' });
  el.resultTitle?.focus({ preventScroll: true });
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

function render() {
  showSelected(Boolean(state.file));
  const valid = Boolean(state.file) && Boolean(state.signatureDataUrl) && state.placements.length > 0;
  el.saveBtn.disabled = !valid || state.busy;
  el.saveBtn.hidden = state.busy || Boolean(state.result);
  el.placeBottomBtn.disabled = !(state.file && state.signatureDataUrl) || state.busy;
  el.undoBtn.disabled = !state.placements.length || state.busy;
  el.prevPage.disabled = !state.info || state.pageIndex <= 0 || state.busy;
  el.nextPage.disabled = !state.info || state.pageIndex >= state.info.pageCount - 1 || state.busy;
  el.signClear.disabled = state.busy;
  el.signFileInput.disabled = state.busy;
  if (el.signColors) {
    for (const swatch of el.signColors.querySelectorAll('[data-color]')) swatch.disabled = state.busy;
  }
  if (el.signColorInput) el.signColorInput.disabled = state.busy;
  el.scaleValue.textContent = `${el.scaleRange.value}%`;
  el.resultEmpty.hidden = Boolean(state.result);
  el.resultBody.hidden = !state.result;
  el.resultBadge.textContent = state.busy
    ? t('Обрабатываем', 'Processing')
    : state.result
      ? t('Готово', 'Ready')
      : state.file
        ? t('Локально', 'Local')
        : t('Локально', 'Local');
  setToolState(el.dropzone, {
    hasFile: Boolean(state.file),
    processing: state.busy,
    success: Boolean(state.result),
    error: !el.fileErrors.hidden || !el.processError.hidden,
  });
  if (!state.result) {
    for (const link of [el.continueMerge, el.continueSplit, el.continueOrganize, el.continueCompress]) {
      link.hidden = true;
    }
    return;
  }
  el.resultName.textContent = state.result.filename;
  el.resultMeta.textContent = t(
    `${state.result.pageCount} страниц · ${state.result.placements} подписей`,
    `${state.result.pageCount} pages · ${state.result.placements} signatures`,
  );
  for (const link of [el.continueMerge, el.continueSplit, el.continueOrganize, el.continueCompress]) {
    link.hidden = state.busy;
  }
}

async function saveSigned() {
  if (state.busy || !state.file || !state.signatureDataUrl || !state.placements.length) return;
  state.busy = true;
  state.result = null;
  let saved = false;
  clearProcessError();
  setStatus(el.processStatus, t('Ставим подпись в PDF…', 'Placing the signature in the PDF…'));
  render();
  try {
    const bytes = new Uint8Array(await state.file.arrayBuffer());
    const output = await runPdfOperation('sign', async () => {
      const pdf = await PDFDocument.load(bytes, {
        ignoreEncryption: false,
        updateMetadata: false,
      });
      const signature = await pdf.embedPng(dataUrlToBytes(state.signatureDataUrl));
      const aspect = placementAspect();
      for (const placement of state.placements) {
        const preview = state.preview;
        const canvas = document.createElement('canvas');
        const viewport = await preview.renderPage(placement.pageIndex + 1, canvas, { maxSide: 1400 });
        const rect = placementPdfRect(placement, {
          width: viewport.width,
          height: viewport.height,
          toPdfPoint: viewport.toPdfPoint,
        }, aspect);
        const page = pdf.getPage(placement.pageIndex);
        page.drawImage(signature, rect);
        canvas.width = 0;
        canvas.height = 0;
      }
      return pdf.save({ useObjectStreams: false });
    });
    const check = await inspectPdf(output);
    if (check.pageCount !== state.info.pageCount) throw new PdfToolError('broken');
    state.result = {
      blob: new Blob([output], { type: 'application/pdf' }),
      filename: signedPdfName(state.file.name),
      pageCount: check.pageCount,
      placements: state.placements.length,
    };
    setStatus(el.processStatus, t('Подписанный PDF готов.', 'The signed PDF is ready.'), 'is-success');
    await renderPage();
    saved = true;
  } catch (error) {
    state.result = null;
    setStatus(el.processStatus, '');
    showProcessError(pdfErrorMessage(error, IS_EN));
  } finally {
    state.busy = false;
    render();
    if (saved && state.result) revealResult();
  }
}

function clearAll() {
  state.generation += 1;
  state.preview?.destroy();
  state.preview = null;
  state.file = null;
  state.info = null;
  state.pageIndex = 0;
  state.placements = [];
  state.selectedId = null;
  clearSignature();
  state.result = null;
  state.busy = false;
  state.view = null;
  el.fileInput.value = '';
  el.pageCanvas.width = 0;
  el.pageCanvas.height = 0;
  el.overlay.replaceChildren();
  el.fileErrors.replaceChildren();
  el.fileErrors.hidden = true;
  setStatus(el.fileStatus, '');
  setStatus(el.processStatus, '');
  clearProcessError();
  render();
}

}
