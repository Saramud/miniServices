/** Keep the native picker and route both input methods to the same handler. */
export function bindFilePicker(input, dropzone, onFiles, { blocked = () => false, limits } = {}) {
  const label = dropzone.querySelector('[data-ready-label]');
  const emptyLabel = label?.textContent;
  const limitsLabel = dropzone.parentElement.querySelector('[data-file-limits]');
  if (limitsLabel && limits) limitsLabel.textContent = limits;

  function deliver(files) {
    if (!input.disabled && !blocked() && files?.length) onFiles(Array.from(files));
  }

  input.addEventListener('change', () => {
    const files = Array.from(input.files || []);
    input.value = '';
    deliver(files);
  });

  function dragOver(event) {
    if (!Array.from(event.dataTransfer?.types || []).includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    const allowed = !input.disabled && !blocked();
    event.dataTransfer.dropEffect = allowed ? 'copy' : 'none';
    dropzone.classList.toggle('is-dragging', allowed);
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
    deliver(event.dataTransfer?.files);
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
