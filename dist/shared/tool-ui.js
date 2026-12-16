import { addDeviceSizeHint } from './device-size.js';
import { bindSavedPicker } from './saved-picker.js';

/** Use the tool's own file validation for native, dropped and saved files. */
export function bindFilePicker(input, dropzone, onFiles, { blocked = () => false, limits, deviceSize } = {}) {
  const label = dropzone.querySelector('[data-ready-label]');
  const emptyLabel = label?.textContent;
  const limitsLabel = dropzone.parentElement.querySelector('[data-file-limits]');
  if (limitsLabel && limits) limitsLabel.textContent = limits;
  if (deviceSize) addDeviceSizeHint(input, deviceSize);

  const allowed = () => !input.disabled && !blocked();
  function deliver(files) {
    if (allowed() && files?.length) onFiles(Array.from(files));
  }
  const saved = bindSavedPicker(input, dropzone, allowed, deliver);

  function readSelection() {
    const files = Array.from(input.files || []);
    input.value = '';
    deliver(files);
  }
  input.addEventListener('change', readSelection);
  // A native picker can finish before the tool's module loads. Let the
  // caller finish initializing its UI before delivering that selection.
  if (input.files?.length) queueMicrotask(readSelection);

  function dragOver(event) {
    if (!saved?.isDragging(event) && !Array.from(event.dataTransfer?.types || []).includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    const enabled = allowed();
    event.dataTransfer.dropEffect = enabled ? 'copy' : 'none';
    dropzone.classList.toggle('is-dragging', enabled);
  }

  dropzone.addEventListener('dragenter', dragOver);
  dropzone.addEventListener('dragover', dragOver);
  dropzone.addEventListener('dragleave', (event) => {
    if (dropzone.contains(event.relatedTarget)) return;
    dropzone.classList.remove('is-dragging');
  });
  dropzone.addEventListener('dragend', () => dropzone.classList.remove('is-dragging'));
  dropzone.addEventListener('drop', (event) => {
    event.preventDefault();
    event.stopPropagation();
    dropzone.classList.remove('is-dragging');
    if (saved?.isDragging(event)) saved.drop();
    else deliver(event.dataTransfer?.files);
  });

  const body = dropzone.closest('body');
  return function showSelected(hasFile) {
    body.dataset.hasFile = String(hasFile);
    if (!label) return;
    const nextLabel = hasFile ? label.dataset.readyLabel : emptyLabel;
    if (label.textContent !== nextLabel) label.textContent = nextLabel;
  };
}

export function bindAdvancedSettings(root) {
  for (const details of root.querySelectorAll('details.advanced')) {
    const summary = details.querySelector('summary');
    const sync = () => summary.setAttribute('aria-expanded', String(details.open));
    details.addEventListener('toggle', sync);
    sync();
  }
}

export function revealSettingError(field) {
  const details = field.closest('details.advanced');
  if (!details || details.open) return;
  details.open = true;
  if (field.isConnected) field.focus();
}

/** Publish the state on this tool's own body, including during background work. */
export function setToolState(picker, { hasFile, processing, success, partial, error }) {
  let phase = hasFile ? 'ready' : 'empty';
  if (processing) phase = 'processing';
  else if (partial) phase = 'partial-success';
  else if (error) phase = 'error';
  else if (success) phase = 'success';
  picker.closest('body').dataset.toolState = phase;
}

/** Both photo queues share the same thumbnail, filename, metadata and action layout. */
export function photoQueueRow(item, detail, { grip, rotation = 0 } = {}) {
  const row = document.createElement('div');
  row.className = 'queue-item';
  row.dataset.id = String(item.id);
  const thumb = document.createElement('div');
  thumb.className = 'queue-item__thumb';
  const image = document.createElement('img');
  image.src = item.thumb;
  image.alt = '';
  if (rotation) image.style.transform = `rotate(${rotation}deg)`;
  thumb.append(image);

  const text = document.createElement('div');
  text.className = 'queue-item__text';
  const name = document.createElement('strong');
  name.textContent = item.name;
  name.title = item.name;
  const meta = document.createElement('span');
  meta.textContent = detail;
  text.append(name, meta);

  const actions = document.createElement('div');
  actions.className = 'queue-item__actions';
  if (grip) row.append(grip);
  row.append(thumb, text, actions);
  return { row, actions };
}
