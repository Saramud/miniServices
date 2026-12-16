import { initLanguage } from '../shared/lang.js';
import { isActiveView } from '../shared/nav-guard.js';
import { bindFilePicker, setToolState } from '../shared/tool-ui.js';
import { registerDestination, bindOutputAction } from '../shared/handoff.js';
import { registerResultAction } from '../shared/files-action.js';
import {
  ImageToolError,
  clampCropRect,
  closeSource,
  cropImageBlob,
  decodeImageBlob,
  drawCropPreview,
  extensionForType,
  fitCropToAspect,
  formatFileSize,
  orientedSize,
  rotateCropRect,
  sanitizeFileBase,
  triggerDownload,
} from '../shared/image-tools.js';
import { imageErrorMessage, photoDetail } from '../shared/image-batch-ui.js';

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
  aspect: $('aspect'),
  rotateLeft: $('rotateLeft'),
  rotateRight: $('rotateRight'),
  resetBtn: $('resetBtn'),
  cropX: $('cropX'),
  cropY: $('cropY'),
  cropW: $('cropW'),
  cropH: $('cropH'),
  cropError: $('cropError'),
  cropBtn: $('cropBtn'),
  processStatus: $('processStatus'),
  processError: $('processError'),
  cropStage: $('cropStage'),
  cropCanvas: $('cropCanvas'),
  cropOverlay: $('cropOverlay'),
  cropBox: $('cropBox'),
  sourceInfo: $('sourceInfo'),
  resultEmpty: $('resultEmpty'),
  resultBody: $('resultBody'),
  resultBadge: $('resultBadge'),
  resultName: $('resultName'),
  resultMeta: $('resultMeta'),
  downloadBtn: $('downloadBtn'),
  continueResize: $('continueResize'),
  continueConvert: $('continueConvert'),
  continueCompress: $('continueCompress'),
  continuePdf: $('continuePdf'),
};
const pageBody = el.dropzone.closest('body');
const state = {
  file: null,
  sourceType: '',
  width: 0,
  height: 0,
  rotation: 0,
  crop: null,
  previewSource: null,
  result: null,
  busy: false,
  generation: 0,
  scale: 1,
  drag: null,
};

const showSelected = bindFilePicker(el.fileInput, el.dropzone, addFile, {
  blocked: () => state.busy,
  limits: t(
    'Одно JPG, PNG или WebP до 25 МиБ и 40 Мп.',
    'One JPG, PNG or WebP up to 25 MiB and 40 MP.',
  ),
});

init();

function init() {
  el.clearAll.addEventListener('click', () => {
    clearAll();
    el.fileInput.focus();
  });
  el.rotateLeft.addEventListener('click', () => rotate(-90));
  el.rotateRight.addEventListener('click', () => rotate(90));
  el.resetBtn.addEventListener('click', resetCrop);
  el.aspect.addEventListener('change', () => {
    if (!state.crop || !state.width) return;
    state.crop = fitCropToAspect(state.crop, aspect(), oriented().widthPx, oriented().heightPx);
    updateCropUi();
  });
  for (const input of [el.cropX, el.cropY, el.cropW, el.cropH]) {
    input.addEventListener('change', applyInputs);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        input.blur();
      }
    });
  }
  el.cropBtn.addEventListener('click', cropNow);
  el.downloadBtn.addEventListener('click', () => {
    if (state.result) triggerDownload(state.result.blob, state.result.filename);
  });
  el.cropCanvas.addEventListener('pointerdown', beginDraw);
  el.cropBox.addEventListener('pointerdown', beginBoxDrag);
  window.addEventListener('pointermove', moveDrag);
  window.addEventListener('pointerup', endDrag);
  bindOutputAction(el.continueResize, getOutputs, showProcessError);
  bindOutputAction(el.continueConvert, getOutputs, showProcessError);
  bindOutputAction(el.continueCompress, getOutputs, showProcessError);
  bindOutputAction(el.continuePdf, getOutputs, showProcessError);
  registerDestination(pageBody, {
    hasInputs: () => Boolean(state.file),
    busy: () => state.busy,
    canAdd: false,
    report: (text) => setStatus(el.fileStatus, text, 'is-error'),
    acceptInputs: (files) => {
      if (files.length > 1) {
        setStatus(el.fileStatus, t(
          'Обрезка работает с одним фото за раз. Для пакета используйте «Изменить размер» или «Сжать фото».',
          'Crop works with one photo at a time. For a batch use Resize or Compress.',
        ), 'is-error');
        return;
      }
      addFile(files, { replace: true });
    },
  });
  registerResultAction(getOutputs, {
    rename([filename]) { state.result.filename = filename; render(); },
  });
  initLanguage();
  render();
}

function getOutputs() {
  return state.result ? [{
    blob: state.result.blob,
    filename: state.result.filename,
    kind: 'image',
    mime: state.result.blob.type,
    metadata: { width: state.result.width, height: state.result.height },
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

function setStatus(element, message, kind = '') {
  element.textContent = message;
  element.classList.toggle('is-success', kind === 'is-success');
  element.classList.toggle('is-error', kind === 'is-error');
}

function aspect() {
  if (!el.aspect.value || el.aspect.value === 'free') return null;
  const value = Number(el.aspect.value);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function oriented() {
  return orientedSize(state.width, state.height, state.rotation);
}

async function addFile(files, { replace = false } = {}) {
  if (state.busy) return;
  const file = files[0];
  if (!file) return;
  if (!replace && state.file) {
    setStatus(el.fileStatus, t('Сначала начните заново, чтобы выбрать другое фото.', 'Start over to choose another photo.'), 'is-error');
    return;
  }
  const generation = state.generation;
  el.fileErrors.replaceChildren();
  el.fileErrors.hidden = true;
  setStatus(el.fileStatus, t('Читаем фотографию…', 'Reading the photo…'));
  try {
    if (file.size > 25 * 1024 * 1024) throw new ImageToolError('size');
    const decoded = await decodeImageBlob(file, { allowWebp: true });
    let preview;
    try {
      preview = drawCropPreview(decoded.source, decoded.widthPx, decoded.heightPx, 0, 1000);
    } finally {
      closeSource(decoded.source);
    }
    if (generation !== state.generation) return;
    state.file = file;
    state.sourceType = decoded.type;
    state.width = decoded.widthPx;
    state.height = decoded.heightPx;
    state.rotation = 0;
    state.crop = { x: 0, y: 0, width: decoded.widthPx, height: decoded.heightPx };
    state.previewSource = preview.canvas;
    state.result = null;
    el.aspect.value = 'free';
    setStatus(el.fileStatus, t(
      `Фото открыто: ${decoded.widthPx} × ${decoded.heightPx} px, ${formatFileSize(file.size, 'ru')}.`,
      `Photo opened: ${decoded.widthPx} × ${decoded.heightPx} px, ${formatFileSize(file.size, 'en')}.`,
    ), 'is-success');
    renderPreview();
    render();
  } catch (error) {
    if (generation !== state.generation) return;
    setStatus(el.fileStatus, '');
    const item = document.createElement('li');
    item.textContent = `${file.name}: ${imageErrorMessage(error, IS_EN)}.`;
    el.fileErrors.append(item);
    el.fileErrors.hidden = false;
    render();
  }
}

function renderPreview() {
  if (!state.file || !state.previewSource) return;
  const orientedSizeValue = oriented();
  const preview = drawCropPreview(
    state.previewSource,
    state.width,
    state.height,
    state.rotation,
    1000,
  );
  el.cropCanvas.width = preview.canvas.width;
  el.cropCanvas.height = preview.canvas.height;
  const context = el.cropCanvas.getContext('2d', { alpha: false });
  context.drawImage(preview.canvas, 0, 0);
  state.scale = el.cropCanvas.width / orientedSizeValue.widthPx;
  updateCropUi();
}

function updateCropUi() {
  if (!state.crop) return;
  const orientedSizeValue = oriented();
  const crop = state.crop;
  el.cropBox.style.left = `${crop.x / orientedSizeValue.widthPx * 100}%`;
  el.cropBox.style.top = `${crop.y / orientedSizeValue.heightPx * 100}%`;
  el.cropBox.style.width = `${crop.width / orientedSizeValue.widthPx * 100}%`;
  el.cropBox.style.height = `${crop.height / orientedSizeValue.heightPx * 100}%`;
  el.cropX.value = String(crop.x);
  el.cropY.value = String(crop.y);
  el.cropW.value = String(crop.width);
  el.cropH.value = String(crop.height);
  el.sourceInfo.textContent = t(
    `Исходник: ${state.width} × ${state.height} px. После поворота: ${orientedSizeValue.widthPx} × ${orientedSizeValue.heightPx} px. Обрезка: ${crop.width} × ${crop.height} px.`,
    `Source: ${state.width} × ${state.height} px. Rotated: ${orientedSizeValue.widthPx} × ${orientedSizeValue.heightPx} px. Crop: ${crop.width} × ${crop.height} px.`,
  );
}

function applyInputs() {
  if (!state.file) return;
  const values = [el.cropX, el.cropY, el.cropW, el.cropH].map((input) => Number(input.value));
  if (values.some((value) => !Number.isFinite(value))) {
    el.cropError.textContent = t('Введите целые пиксели.', 'Enter whole pixels.');
    el.cropError.hidden = false;
    return;
  }
  el.cropError.hidden = true;
  const orientedSizeValue = oriented();
  let crop = {
    x: values[0],
    y: values[1],
    width: Math.max(1, values[2]),
    height: Math.max(1, values[3]),
  };
  if (aspect()) crop = fitCropToAspect(crop, aspect(), orientedSizeValue.widthPx, orientedSizeValue.heightPx);
  else crop = clampCropRect(crop, orientedSizeValue.widthPx, orientedSizeValue.heightPx);
  state.crop = crop;
  updateCropUi();
  invalidateResult();
}

function rotate(delta) {
  if (!state.file || state.busy) return;
  const before = oriented();
  state.rotation = (state.rotation + delta + 360) % 360;
  state.crop = rotateCropRect(state.crop, delta / 90, before.widthPx, before.heightPx);
  renderPreview();
  invalidateResult();
}

function resetCrop() {
  if (!state.file || state.busy) return;
  state.rotation = 0;
  state.crop = { x: 0, y: 0, width: state.width, height: state.height };
  el.aspect.value = 'free';
  renderPreview();
  invalidateResult();
}

function pointerPoint(event) {
  const rect = el.cropCanvas.getBoundingClientRect();
  const orientedSizeValue = oriented();
  return {
    x: Math.min(orientedSizeValue.widthPx, Math.max(0, (event.clientX - rect.left) / rect.width * orientedSizeValue.widthPx)),
    y: Math.min(orientedSizeValue.heightPx, Math.max(0, (event.clientY - rect.top) / rect.height * orientedSizeValue.heightPx)),
  };
}

function beginDraw(event) {
  if (!state.file || state.busy || event.button) return;
  const point = pointerPoint(event);
  state.drag = { mode: 'new', startX: point.x, startY: point.y };
  el.cropCanvas.setPointerCapture?.(event.pointerId);
  event.preventDefault();
}

function beginBoxDrag(event) {
  if (!state.file || state.busy) return;
  const handle = event.target.closest('[data-handle]')?.dataset.handle;
  const point = pointerPoint(event);
  state.drag = handle
    ? { mode: 'resize', handle }
    : { mode: 'move', startX: point.x, startY: point.y, origin: { ...state.crop } };
  el.cropBox.setPointerCapture?.(event.pointerId);
  event.preventDefault();
  event.stopPropagation();
}

function moveDrag(event) {
  if (!state.drag || !state.file) return;
  const point = pointerPoint(event);
  const orientedSizeValue = oriented();
  if (state.drag.mode === 'new') {
    let crop = {
      x: Math.min(state.drag.startX, point.x),
      y: Math.min(state.drag.startY, point.y),
      width: Math.abs(point.x - state.drag.startX),
      height: Math.abs(point.y - state.drag.startY),
    };
    crop = aspect()
      ? fitCropToAspect(crop, aspect(), orientedSizeValue.widthPx, orientedSizeValue.heightPx)
      : clampCropRect(crop, orientedSizeValue.widthPx, orientedSizeValue.heightPx);
    state.crop = crop;
  } else if (state.drag.mode === 'move') {
    const dx = point.x - state.drag.startX;
    const dy = point.y - state.drag.startY;
    state.crop = clampCropRect({
      ...state.drag.origin,
      x: state.drag.origin.x + dx,
      y: state.drag.origin.y + dy,
    }, orientedSizeValue.widthPx, orientedSizeValue.heightPx);
  } else if (state.drag.mode === 'resize') {
    const origin = state.crop;
    const right = origin.x + origin.width;
    const bottom = origin.y + origin.height;
    let crop;
    if (state.drag.handle === 'nw') crop = { x: point.x, y: point.y, width: right - point.x, height: bottom - point.y };
    if (state.drag.handle === 'ne') crop = { x: origin.x, y: point.y, width: point.x - origin.x, height: bottom - point.y };
    if (state.drag.handle === 'sw') crop = { x: point.x, y: origin.y, width: right - point.x, height: point.y - origin.y };
    if (state.drag.handle === 'se') crop = { x: origin.x, y: origin.y, width: point.x - origin.x, height: point.y - origin.y };
    crop.width = Math.max(1, crop.width);
    crop.height = Math.max(1, crop.height);
    state.crop = aspect()
      ? fitCropToAspect(crop, aspect(), orientedSizeValue.widthPx, orientedSizeValue.heightPx)
      : clampCropRect(crop, orientedSizeValue.widthPx, orientedSizeValue.heightPx);
  }
  updateCropUi();
  event.preventDefault();
}

function endDrag() {
  if (!state.drag) return;
  state.drag = null;
  invalidateResult();
}

function invalidateResult() {
  state.result = null;
  clearProcessError();
  setStatus(el.processStatus, '');
  render();
}

function render() {
  showSelected(Boolean(state.file));
  const valid = Boolean(state.file) && Boolean(state.crop) && state.crop.width > 0 && state.crop.height > 0;
  el.cropBtn.disabled = !valid || state.busy;
  el.cropBtn.hidden = state.busy || Boolean(state.result);
  el.resultEmpty.hidden = Boolean(state.result) || Boolean(state.file);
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
    for (const link of [el.continueResize, el.continueConvert, el.continueCompress, el.continuePdf]) link.hidden = true;
    return;
  }
  el.resultName.textContent = state.result.filename;
  el.resultMeta.textContent = `${state.result.width} × ${state.result.height} px · ${formatFileSize(state.result.size, IS_EN ? 'en' : 'ru')}`;
  for (const link of [el.continueResize, el.continueConvert, el.continueCompress, el.continuePdf]) link.hidden = state.busy;
}

async function cropNow() {
  if (state.busy || !state.file || !state.crop) return;
  state.busy = true;
  state.result = null;
  clearProcessError();
  setStatus(el.processStatus, t('Обрезаем фотографию…', 'Cropping the photo…'));
  render();
  try {
    const crop = clampCropRect(state.crop, oriented().widthPx, oriented().heightPx);
    const format = state.sourceType === 'image/png' ? 'png' : state.sourceType === 'image/webp' ? 'webp' : 'jpeg';
    const unchanged = state.rotation === 0 &&
      crop.x === 0 && crop.y === 0 &&
      crop.width === state.width && crop.height === state.height;
    let blob;
    let widthPx;
    let heightPx;
    let finalName;
    if (unchanged) {
      blob = state.file;
      widthPx = state.width;
      heightPx = state.height;
      finalName = state.file.name;
    } else {
      const rendered = await cropImageBlob(state.file, {
        ...crop,
        rotation: state.rotation,
        format,
        quality: 0.95,
        allowWebp: true,
      });
      blob = rendered.blob;
      widthPx = rendered.widthPx;
      heightPx = rendered.heightPx;
      finalName = `${sanitizeFileBase(state.file.name, t('изображение', 'image'))}-${widthPx}x${heightPx}.${extensionForType(rendered.type)}`;
    }
    state.result = {
      blob,
      filename: finalName,
      width: widthPx,
      height: heightPx,
      size: blob.size,
    };
    setStatus(el.processStatus, t(
      `Готово: ${widthPx} × ${heightPx} px, ${formatFileSize(blob.size, 'ru')}.`,
      `Ready: ${widthPx} × ${heightPx} px, ${formatFileSize(blob.size, 'en')}.`,
    ), 'is-success');
  } catch (error) {
    state.result = null;
    setStatus(el.processStatus, '');
    showProcessError(imageErrorMessage(error, IS_EN));
  } finally {
    state.busy = false;
    render();
  }
}

function clearAll() {
  state.generation += 1;
  state.file = null;
  state.sourceType = '';
  state.width = 0;
  state.height = 0;
  state.rotation = 0;
  state.crop = null;
  state.previewSource = null;
  state.result = null;
  state.busy = false;
  state.drag = null;
  el.fileInput.value = '';
  el.cropCanvas.width = 0;
  el.cropCanvas.height = 0;
  el.cropBox.style.left = '0';
  el.cropBox.style.top = '0';
  el.cropBox.style.width = '0';
  el.cropBox.style.height = '0';
  el.fileErrors.replaceChildren();
  el.fileErrors.hidden = true;
  el.sourceInfo.textContent = '';
  setStatus(el.fileStatus, '');
  setStatus(el.processStatus, '');
  clearProcessError();
  render();
}

}
