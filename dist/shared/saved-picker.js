import { getFileBlob, groupFiles, isFilesSupported, matchesFileInput } from './files.js';
import { closeFilesUI, createFormatFilter, fileColumnHeadings, fileDetails, icon, registerSavedPicker, showFilesToast } from './files-ui.js';

const DRAG_TYPE = 'application/x-miniservices-selection';

function element(tag, className, text = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

export function bindSavedPicker(input, dropzone, allowed, deliver) {
  if (!isFilesSupported()) return;
  const body = dropzone.closest('body');
  const en = document.documentElement.lang === 'en';
  const multiple = input.multiple;
  const { accept } = input;
  const accepts = items => (multiple || items.length === 1) &&
    items.every(item => matchesFileInput(item, accept));
  let available = [];
  let dragged;
  let reading = false;
  let generation = 0;
  const selected = new Set();

  const panel = element('details', 'saved-picker');
  panel.hidden = true;
  const summary = element('summary', 'saved-picker__toggle');
  const count = element('span', 'saved-picker__count');
  summary.append(icon('icon-folder-open'), en ? 'From saved files' : 'Из сохранённых', count, icon('icon-chevron-down'));
  const list = element('div', 'saved-picker__list');
  list.classList.toggle('saved-picker__list--multiple', multiple);
  const format = createFormatFilter(() => {
    selected.clear();
    render();
  });
  const hint = element('p', 'saved-picker__hint', multiple
    ? (en ? 'Select files or drag them to the area above.' : 'Отметьте файлы или перетащите их в область выше.')
    : (en ? 'Choose a file or drag it to the area above.' : 'Выберите файл или перетащите его в область выше.'));
  const add = element('button', 'button button--primary saved-picker__add');
  add.type = 'button';
  const checked = () => available.filter(item => selected.has(item.id));
  add.addEventListener('click', () => void choose(checked()));
  panel.append(summary, hint, format.select, list);
  if (multiple) panel.append(add);
  dropzone.after(panel);

  function updateAction() {
    add.disabled = reading || !selected.size;
    add.textContent = (en ? 'Add files' : 'Добавить') + (selected.size ? ` (${selected.size})` : '');
  }

  async function choose(items) {
    if (reading || !items.length || !accepts(items) || !input.isConnected) return;
    const busy = () => !allowed() || body.dataset.toolState === 'processing';
    const wait = () => showFilesToast(en ? 'Wait for the current task to finish.' : 'Дождитесь завершения обработки.');
    if (busy()) return wait();
    const token = generation;
    reading = true;
    panel.setAttribute('aria-busy', 'true');
    updateAction();
    try {
      const files = [];
      for (const item of items) {
        const blob = await getFileBlob(item.id);
        if (generation !== token || !input.isConnected) return;
        const current = available.find(entry => entry.id === item.id);
        if (!blob || !current) throw new Error('missing');
        files.push(new File([blob], current.filename, { type: current.mime || blob.type }));
      }
      if (busy()) return wait();
      selected.clear();
      panel.open = false;
      summary.focus({ preventScroll: true });
      deliver(files);
    } catch {
      if (generation === token && input.isConnected) showFilesToast(en
        ? 'Could not open the selection. Check your saved files and try again.'
        : 'Не удалось открыть выбранные файлы. Проверьте их в «Файлах» и попробуйте снова.');
    } finally {
      reading = false;
      panel.removeAttribute('aria-busy');
      updateAction();
    }
  }

  function endDrag() {
    dragged = null;
    dropzone.classList.remove('is-dragging');
  }
  function enableDrag(row, getItems, fromDialog = true) {
    row.draggable = true;
    if (fromDialog) row.title = en ? 'Drag to the file area' : 'Перетащите в область выбора файлов';
    row.addEventListener('dragstart', event => {
      const items = getItems();
      if (!accepts(items) || !allowed() || reading || !dropzone.getClientRects().length) {
        event.preventDefault();
        return;
      }
      // Only a marker leaves the page. Names, IDs and bytes stay in this view.
      dragged = items;
      event.dataTransfer.setData(DRAG_TYPE, 'copy');
      event.dataTransfer.effectAllowed = 'copy';
      // Let the browser capture the drag image before dismissing the modal.
      if (fromDialog) setTimeout(() => {
        if (dragged) closeFilesUI();
      }, 0);
    });
    row.addEventListener('dragend', endDrag);
  }

  function render() {
    list.replaceChildren();
    if (!panel.open) return;
    list.append(fileColumnHeadings());
    for (const item of available.filter(format.matches)) {
      const row = element(multiple ? 'label' : 'button', 'saved-picker__row');
      if (multiple) {
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = selected.has(item.id);
        box.addEventListener('change', () => {
          if (box.checked) selected.add(item.id);
          else selected.delete(item.id);
          updateAction();
        });
        row.append(box);
      } else {
        row.type = 'button';
        row.addEventListener('click', () => void choose([item]));
      }
      const name = element('span', 'saved-picker__name', item.filename);
      name.title = item.filename;
      row.append(name, ...fileDetails(item));
      enableDrag(row, () => selected.has(item.id) ? checked() : [item], false);
      list.append(row);
    }
    updateAction();
  }

  panel.addEventListener('toggle', render);
  body.addEventListener('miniservices:leave', () => {
    generation++;
    endDrag();
    panel.open = false;
    format.select.value = '';
    selected.clear();
  });
  registerSavedPicker(body, {
    accepts, choose, enableDrag,
    update(items) {
      available = groupFiles(items.filter(item => matchesFileInput(item, accept))).flatMap(group => group.items);
      format.update(available);
      const ids = new Set(available.map(item => item.id));
      for (const id of selected) if (!ids.has(id)) selected.delete(id);
      count.textContent = String(available.length);
      panel.hidden = !available.length;
      if (panel.hidden) panel.open = false;
      render();
    },
  });
  return {
    // WebKit can hide custom types during dragover. Only this picker's own
    // dragstart can populate dragged, and native file drops take priority.
    isDragging: event => Boolean(dragged) && !Array.from(event.dataTransfer.types).includes('Files'),
    drop() {
      void choose(dragged);
      endDrag();
    },
  };
}
