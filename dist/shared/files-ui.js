/**
 * Header shelf UI.
 *
 * The button is injected into the current header and the dialog lives outside
 * <body>, so client-side navigation can replace the page without losing the
 * shelf window or its focus handling.
 */

import {
  FilesError,
  deleteFiles,
  filesBudget,
  formatBytes,
  formatFileDate,
  getFileBlob,
  groupFiles,
  isFilesSupported,
  listFiles,
  matchesFileInput,
  renameFile,
  renamedFilename,
  splitFilename,
  saveFiles,
  subscribe,
  toolAcceptsKind,
  LARGE_FILE_BYTES,
} from './files.js';
import { TOOL_REGISTRY, routeFor, toolById, toolByPath } from './tool-registry.js';
import { currentSiteBase, withSiteBase } from './site-path.js';

const ICON = 'catalog-icons.svg';
const DIALOG_ID = 'filesDialog';
let dialog = null;
let headerButton = null;
let toast = null;
let toastTimer = 0;
let subscribed = false;
let renderToken = 0;
let shelfItems = [];
let refreshToken = 0;
const pickers = new WeakMap();

export function registerSavedPicker(body, picker) {
  pickers.set(body, picker);
  picker.update(shelfItems);
}

const lang = () => (String(document.documentElement.lang || 'ru').toLowerCase().startsWith('en') ? 'en' : 'ru');
const t = (ru, en) => (lang() === 'en' ? en : ru);

function compatibleFiles(items) {
  const input = document.getElementById('fileInput');
  return input ? items.filter(item => matchesFileInput(item, input.accept)) : items;
}

function fileFormat(item) {
  const ext = splitFilename(item.filename).ext.slice(1).toUpperCase();
  return ext === 'JPEG' ? 'JPG' : ext;
}

function column(className, value) {
  const cell = document.createElement('span');
  cell.className = className;
  cell.textContent = value;
  return cell;
}

export function fileColumnHeadings() {
  const head = document.createElement('div');
  head.className = 'file-columns';
  head.append(
    column('file-columns__name', t('Имя', 'Name')),
    column('file-size', t('Размер', 'Size')),
    column('file-type', t('Тип', 'Type')),
  );
  return head;
}

export function fileDetails(item) {
  return [
    column('file-size', formatBytes(item.size, lang())),
    column('file-type', fileFormat(item) || '—'),
  ];
}

// Both lists expose only formats present in the current scope.
export function createFormatFilter(onChange) {
  const select = document.createElement('select');
  select.className = 'files-format';
  select.addEventListener('change', onChange);
  return {
    select,
    update(items) {
      const previous = select.value;
      const formats = [...new Set(items.map(fileFormat).filter(Boolean))].sort();
      select.setAttribute('aria-label', t('Формат файла', 'File format'));
      select.replaceChildren(new Option(t('Все форматы', 'All formats'), ''));
      for (const format of formats) select.add(new Option(format, format));
      select.hidden = formats.length < 2;
      if (!select.hidden && formats.includes(previous)) select.value = previous;
    },
    matches: item => !select.value || fileFormat(item) === select.value,
  };
}

function iconHref(id) {
  return `${currentSiteBase()}${ICON}#${id}`;
}

export function icon(id, className = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  if (className) svg.setAttribute('class', className);
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', iconHref(id));
  svg.append(use);
  return svg;
}

function closeIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M6 6l12 12M18 6L6 18');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.8');
  path.setAttribute('stroke-linecap', 'round');
  svg.append(path);
  return svg;
}

function toolName(tool) {
  if (!tool) return t('Инструмент', 'Tool');
  return lang() === 'en' ? tool.titleEn || tool.id : tool.titleRu || tool.id;
}

function currentToolId() {
  const base = currentSiteBase();
  let path = location.pathname;
  if (base !== '/' && path.startsWith(base)) path = `/${path.slice(base.length)}`;
  return toolByPath(path)?.id || '';
}

function pluralFiles(count) {
  if (lang() === 'en') return `${count} file${count === 1 ? '' : 's'}`;
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} файл`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} файла`;
  return `${count} файлов`;
}

function errorText(error) {
  const code = error instanceof FilesError ? error.code : '';
  const messages = {
    name: t('Проверьте имя файла.', 'Check the file name.'),
    changed: t('Файл уже изменён или удалён. Откройте список заново.', 'The file was changed or removed. Reopen Files.'),
    quota: t('В браузере не хватает места. Удалите файлы или скачайте результат.', 'The browser is out of space. Delete files or download the result.'),
    budget: t('Файлы не помещаются в лимит «Файлов». Удалите что-нибудь или скачайте результат.', 'The files do not fit in the Files limit. Delete something or download the result.'),
    full: t('В «Файлах» уже 100 файлов. Удалите лишние.', 'Files already holds 100 items. Delete some first.'),
    blob: t('У результата нет файла для сохранения.', 'The result has no file to save.'),
    unsupported: t('Этот браузер не поддерживает локальное хранилище файлов.', 'This browser does not support local file storage.'),
    blocked: t('Хранилище занято другой вкладкой. Закройте лишние вкладки и повторите.', 'Storage is busy in another tab. Close extra tabs and retry.'),
    storage: t('Не удалось прочитать или сохранить файл в браузере.', 'Could not read or save the file in the browser.'),
  };
  return messages[code] || t('Не удалось сохранить файл.', 'Could not save the file.');
}

function ensureHeaderButton() {
  const header = document.querySelector('.site-header__inner');
  if (!header) return null;
  const existing = header.querySelector('.files-button');
  if (existing) {
    headerButton = existing;
    updateHeaderButton();
    return existing;
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'key key--icon files-button';
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-controls', DIALOG_ID);
  button.setAttribute('aria-expanded', 'false');
  button.append(icon('icon-archive-box'));
  const label = document.createElement('span');
  label.className = 'files-button__label';
  label.textContent = t('Мои файлы', 'My files');
  button.append(label);
  const count = document.createElement('span');
  count.className = 'files-button__count';
  count.hidden = true;
  button.append(count);
  button.addEventListener('click', () => {
    if (dialog?.open) closeFilesUI();
    else void openFilesDialog();
  });
  const langSwitch = header.querySelector('.lang-switch');
  if (langSwitch) header.insertBefore(button, langSwitch);
  else header.append(button);
  headerButton = button;
  updateHeaderButton();
  return button;
}

function updateHeaderButton(count = null) {
  if (!headerButton) return;
  const label = t('Мои файлы', 'My files');
  const title = count > 0 ? `${label}: ${pluralFiles(count)}` : label;
  headerButton.setAttribute('data-tip', title);
  headerButton.setAttribute('aria-label', title);
  const text = headerButton.querySelector('.files-button__label');
  if (text) text.textContent = label;
  const badge = headerButton.querySelector('.files-button__count');
  if (!badge) return;
  if (count === null) return;
  badge.hidden = count < 1;
  badge.textContent = count > 99 ? '99+' : String(count);
}

function createDialog() {
  if (dialog) return dialog;
  dialog = document.createElement('dialog');
  dialog.id = DIALOG_ID;
  dialog.className = 'files-dialog';
  dialog.setAttribute('aria-labelledby', 'filesTitle');

  const head = document.createElement('div');
  head.className = 'files-dialog__head';
  const titles = document.createElement('div');
  const heading = document.createElement('h2');
  heading.id = 'filesTitle';
  heading.tabIndex = -1;
  heading.autofocus = true;
  const note = document.createElement('p');
  note.className = 'files-dialog__note';
  titles.append(heading, note);
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'icon-button';
  close.setAttribute('aria-label', t('Закрыть', 'Close'));
  close.setAttribute('data-tip', t('Закрыть', 'Close'));
  close.append(closeIcon());
  close.addEventListener('click', () => closeFilesUI());
  head.append(titles, close);

  const filters = document.createElement('div');
  filters.className = 'files-filters';
  const scope = document.createElement('select');
  scope.className = 'files-scope';
  scope.append(new Option('', 'tool'), new Option('', 'all'));
  const format = createFormatFilter(() => void renderList());
  scope.addEventListener('change', () => {
    format.select.value = '';
    void renderList();
  });
  filters.append(scope, format.select);
  head.insertBefore(filters, close);

  const body = document.createElement('div');
  body.className = 'files-dialog__body';
  const list = document.createElement('div');
  list.className = 'files-list';
  list.id = 'filesList';
  body.append(list);

  const foot = document.createElement('div');
  foot.className = 'files-dialog__foot';
  const usage = document.createElement('p');
  usage.className = 'files-usage';
  usage.id = 'filesUsage';
  const selection = document.createElement('div');
  selection.className = 'files-selection';
  selection.hidden = true;
  foot.append(usage, selection);

  dialog.append(head, body, foot);
  dialog.updateFilters = files => {
    const compatible = compatibleFiles(files);
    const hasTool = Boolean(document.getElementById('fileInput'));
    const all = !hasTool || scope.value === 'all';
    scope.hidden = !hasTool || compatible.length === files.length;
    scope.setAttribute('aria-label', t('Показать файлы', 'Show files'));
    scope.replaceChildren(
      new Option(t('Для сервиса', 'Compatible') + ` (${compatible.length})`, 'tool'),
      new Option(t('Все файлы', 'All files') + ` (${files.length})`, 'all'),
    );
    scope.value = all ? 'all' : 'tool';
    const items = all ? files : compatible;
    note.textContent = !all && items.length
      ? t('Нажмите на имя, чтобы добавить файл.', 'Select a name to add the file.')
      : t('Хранятся только в этом браузере.', 'Stored only in this browser.');
    format.update(items);
    filters.hidden = !files.length || (scope.hidden && format.select.hidden);
    return items.filter(format.matches);
  };
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) closeFilesUI();
  });
  dialog.addEventListener('close', () => {
    headerButton?.setAttribute('aria-expanded', 'false');
    document.documentElement.classList.remove('files-dialog-open');
    if (toast && !toast.hidden) document.documentElement.append(toast);
  });
  document.documentElement.append(dialog);
  return dialog;
}

function headingText() {
  return t('Файлы', 'Files');
}

function updateDialogChrome() {
  if (!dialog) return;
  dialog.querySelector('#filesTitle').textContent = headingText();
  const close = dialog.querySelector('.files-dialog__head .icon-button');
  close.setAttribute('aria-label', t('Закрыть', 'Close'));
  close.setAttribute('data-tip', t('Закрыть', 'Close'));
}

export async function openFilesDialog({ reveal = [] } = {}) {
  if (!isFilesSupported()) return;
  createDialog();
  if (dialog.open) return;
  // A newly saved output (for example PDF from photos) may not be a valid input.
  const showAll = compatibleFiles(reveal).length !== reveal.length;
  dialog.querySelector('.files-scope').value = showAll ? 'all' : 'tool';
  dialog.querySelector('.files-format').value = '';
  await renderList();
  if (!dialog.open) {
    dialog.showModal();
    dialog.querySelector('.files-dialog__body').scrollTop = 0;
    document.documentElement.classList.add('files-dialog-open');
    headerButton?.setAttribute('aria-expanded', 'true');
    if (toast && !toast.hidden) dialog.append(toast);
  }
}

export function closeFilesUI() {
  if (dialog?.open) dialog.close();
  document.documentElement.classList.remove('files-dialog-open');
  headerButton?.setAttribute('aria-expanded', 'false');
}

export async function refreshFilesUI() {
  if (!isFilesSupported()) return;
  ensureHeaderButton();
  const token = ++refreshToken;
  let items;
  try {
    items = await listFiles();
  } catch {
    items = [];
  }
  if (token !== refreshToken) return;
  shelfItems = items;
  updateHeaderButton(compatibleFiles(items).length);
  pickers.get(document.body)?.update(items);
  if (dialog?.open) await renderList();
}

function emptyState(filtered) {
  const wrap = document.createElement('div');
  wrap.className = 'files-empty';
  wrap.append(icon('icon-folder-open'));
  const title = document.createElement('strong');
  if (filtered) {
    title.textContent = t('Нет подходящих файлов', 'No compatible files');
    const hint = document.createElement('p');
    hint.textContent = t('Для этого инструмента в хранилище пока нет файлов нужного формата.',
      'No saved files match the formats this tool accepts.');
    wrap.append(title, hint);
    return wrap;
  }
  title.textContent = t('Пока пусто', 'Nothing here yet');
  const text = document.createElement('p');
  text.textContent = t(
    'Сохраняйте результаты кнопкой «Сохранить в файлы» на любом инструменте.',
    'Save results with the “Save to Files” button on any tool.',
  );
  const link = document.createElement('a');
  link.className = 'button button--ghost';
  link.href = currentSiteBase();
  link.textContent = t('К инструментам', 'Browse tools');
  wrap.append(title, text, link);
  return wrap;
}

function acceptsSavedFile(tool, item) {
  if (!toolAcceptsKind(tool, item.kind)) return false;
  if (item.kind === 'text') {
    const subtitle = /\.(srt|vtt)$/i.test(item.filename || '') || /subrip|vtt/i.test(item.mime || '');
    if (!subtitle && (tool.id === 'translate-subtitles' || tool.id === 'subtitles')) return false;
  }
  return true;
}

function actionButton(label, onClick, className = '') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  button.addEventListener('click', onClick);
  return button;
}

// Use a native dialog for keyboard focus, Escape and a scrollable list of tools.
function actionPanel(title, className) {
  const panel = document.createElement('dialog');
  panel.className = 'files-confirm files-panel ' + className;
  panel.setAttribute('aria-label', title);
  const head = document.createElement('div');
  head.className = 'files-panel__head';
  const heading = document.createElement('h2');
  heading.textContent = title;
  const close = actionButton('', () => panel.close(), 'files-more');
  close.setAttribute('aria-label', t('Закрыть', 'Close'));
  close.append(closeIcon());
  head.append(heading, close);
  panel.append(head);
  panel.addEventListener('click', event => {
    if (event.target !== panel) return;
    const rect = panel.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) panel.close();
  });
  panel.addEventListener('close', () => panel.remove(), { once: true });
  dialog.append(panel);
  return panel;
}

function showTargets(items) {
  const picker = pickers.get(document.body);
  const current = toolById(currentToolId());
  const panel = actionPanel(t('Открыть в…', 'Open in…'), 'files-targets');
  const targets = TOOL_REGISTRY.filter(tool => tool !== current && (items.length === 1 || tool.multiple) &&
    items.every(item => acceptsSavedFile(tool, item)));
  if (current && picker?.accepts(items)) targets.unshift(current);
  for (const tool of targets) {
    const target = actionButton(toolName(tool), () => {
      panel.close();
      if (tool === current) {
        closeFilesUI();
        void picker.choose(items);
      } else {
        void openInTool(items, tool);
      }
    }, 'files-target');
    target.prepend(icon(tool.icon || 'icon-folder-open'));
    panel.append(target);
  }
  if (!targets.length) {
    const help = document.createElement('p');
    help.textContent = t('Нет общего сервиса для выбранных файлов.', 'No tool accepts this selection.');
    panel.append(help);
  }
  panel.showModal();
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

async function downloadItem(item) {
  try {
    const blob = await getFileBlob(item.id);
    if (!blob) throw new FilesError('blob');
    downloadBlob(blob, item.filename);
  } catch {
    showFilesToast(errorText(new FilesError('storage')));
  }
}

function openRenameDialog(names, apply) {
  const box = document.createElement('dialog');
  box.className = 'files-confirm rename-dialog';
  box.setAttribute('aria-labelledby', 'renameTitle');
  const form = document.createElement('form');
  const title = document.createElement('h2');
  title.id = 'renameTitle';
  title.textContent = names.length > 1 ? t('Переименовать файлы', 'Rename files') : t('Переименовать файл', 'Rename file');
  const fields = document.createElement('div');
  fields.className = 'rename-fields';
  const inputs = names.map((name, index) => {
    const { base, ext } = splitFilename(name);
    const label = document.createElement('label');
    label.className = 'result-name';
    const input = document.createElement('input');
    input.className = 'result-name__input';
    input.type = 'text';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.value = base;
    input.required = true;
    input.autofocus = index === 0;
    input.setAttribute('aria-label', t(`Имя файла ${name}`, `File name ${name}`));
    input.addEventListener('input', () => input.setCustomValidity(''));
    const suffix = document.createElement('span');
    suffix.className = 'result-name__ext';
    suffix.textContent = ext;
    label.append(input, suffix);
    if (names.length > 1 && ext.toLowerCase() === '.zip') {
      const caption = document.createElement('strong');
      caption.textContent = t('Имя архива', 'Archive name');
      fields.append(caption);
    }
    fields.append(label);
    return input;
  });
  const actions = document.createElement('div');
  actions.className = 'files-confirm__actions';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'button button--ghost';
  cancel.textContent = t('Отмена', 'Cancel');
  cancel.onclick = () => box.close();
  const save = document.createElement('button');
  save.type = 'submit';
  save.className = 'button button--primary';
  save.textContent = t('Сохранить', 'Save');
  actions.append(cancel, save);
  form.append(title, fields, actions);
  form.onsubmit = async (event) => {
    event.preventDefault();
    const filenames = inputs.map((input, i) => renamedFilename(names[i], input.value));
    const invalid = filenames.indexOf('');
    if (invalid >= 0) {
      const input = inputs[invalid];
      input.setCustomValidity(t('Укажите допустимое имя длиной до 255 байт.', 'Enter a valid name of up to 255 bytes.'));
      input.reportValidity();
      return;
    }
    if (filenames.some((name, i) => name !== names[i])) {
      save.disabled = cancel.disabled = true;
      try {
        await apply(filenames);
      } catch (error) {
        showFilesToast(errorText(error));
      }
    }
    box.close();
  };
  box.append(form);
  box.addEventListener('close', () => box.remove(), { once: true });
  document.documentElement.append(box);
  box.showModal();
  inputs[0].select();
}

export function createRenameButton(getNames, apply) {
  const button = actionButton(t('Переименовать', 'Rename'), () => {
    const names = getNames();
    if (names.length) openRenameDialog(names, async filenames => {
      await apply(filenames);
      showFilesToast(filenames.length === 1
        ? t(`Новое имя — ${filenames[0]}`, `Renamed to ${filenames[0]}`)
        : t('Имена обновлены', 'File names updated'));
    });
  }, 'button button--ghost rename-file');
  button.setAttribute('aria-haspopup', 'dialog');
  button.prepend(icon('icon-rename'));
  return button;
}

function showActions(item, anchor) {
  const panel = actionPanel(item.filename, 'files-actions');
  const source = toolById(item.sourceTool);
  const meta = document.createElement('p');
  meta.textContent = [source && toolName(source), formatFileDate(item.createdAt, lang())].filter(Boolean).join(' · ');
  panel.append(meta);
  function add(label, symbol, action, className = '') {
    const button = actionButton(label, () => {
      panel.close();
      action();
    }, className);
    button.prepend(icon(symbol));
    panel.append(button);
  }
  add(t('Открыть в…', 'Open in…'), 'icon-folder-open', () => showTargets([item]), 'files-open');
  add(t('Скачать', 'Download'), 'icon-download', () => void downloadItem(item), 'files-download');
  add(t('Переименовать', 'Rename'), 'icon-rename', () => {
    openRenameDialog([item.filename], async ([filename]) => {
      await renameFile(item.id, item.filename, filename);
      showFilesToast(t('Файл переименован', 'File renamed'));
    });
  }, 'rename-file');
  add(t('Удалить', 'Delete'), 'icon-trash', () => void removeItem(item), 'files-delete');
  panel.showModal();
  const rect = anchor.getBoundingClientRect();
  const top = rect.bottom + 4;
  panel.style.right = Math.max(8, innerWidth - rect.right) + 'px';
  panel.style.top = Math.max(8, top + panel.offsetHeight < innerHeight - 8
    ? top : rect.top - panel.offsetHeight - 4) + 'px';
}

function checkbox(label) {
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.setAttribute('aria-label', label);
  return box;
}

function itemRow(item, box, checked) {
  const row = document.createElement('div');
  row.className = 'files-item';
  row.setAttribute('role', 'listitem');
  row.dataset.id = item.id;

  const picker = pickers.get(document.body);
  const selectable = picker?.accepts([item]);
  const text = actionButton('', () => {
    if (selectable) {
      closeFilesUI();
      void picker.choose([item]);
    } else showTargets([item]);
  }, 'files-item__text');
  const name = document.createElement('strong');
  name.textContent = item.filename;
  name.title = item.filename;
  text.append(name);
  text.setAttribute('aria-label', (selectable ? t('Добавить ', 'Add ') : t('Открыть ', 'Open ')) + item.filename);
  if (selectable) picker.enableDrag(text, () => box.checked ? checked() : [item]);

  const more = actionButton('•••', () => showActions(item, more), 'files-more');
  more.setAttribute('aria-label', t('Действия с файлом ', 'Actions for ') + item.filename);
  more.setAttribute('aria-haspopup', 'dialog');
  row.append(box, text, ...fileDetails(item), more);
  return row;
}

function renderRows(list, items) {
  const header = fileColumnHeadings();
  const all = checkbox(t('Выбрать все показанные файлы', 'Select all visible files'));
  header.prepend(all);
  list.before(header);
  const boxes = items.map(item => checkbox(t('Выбрать ', 'Select ') + item.filename));
  const checked = () => items.filter((_, index) => boxes[index].checked);
  const bar = dialog.querySelector('.files-selection');
  const count = document.createElement('span');
  count.setAttribute('aria-live', 'polite');
  const open = actionButton(t('Открыть в…', 'Open in…'), () => showTargets(checked()), 'button button--primary');
  const remove = actionButton(t('Удалить', 'Delete'), () => {
    const chosen = checked();
    if (chosen.length === 1) void removeItem(chosen[0]);
    else void removeSelected(chosen);
  }, 'button button--quiet files-delete');
  bar.replaceChildren(count, open, remove);
  function update() {
    const n = checked().length;
    all.checked = n === items.length;
    all.indeterminate = n > 0 && n < items.length;
    count.textContent = pluralFiles(n);
    bar.hidden = !n;
    dialog.querySelector('#filesUsage').hidden = Boolean(n);
  }
  all.addEventListener('change', () => {
    for (const box of boxes) box.checked = all.checked;
    update();
  });
  items.forEach((item, index) => {
    boxes[index].addEventListener('change', update);
    list.append(itemRow(item, boxes[index], checked));
  });
}

async function renderList() {
  if (!dialog) return;
  const token = ++renderToken;
  const list = dialog.querySelector('#filesList');
  const usage = dialog.querySelector('#filesUsage');
  const selection = dialog.querySelector('.files-selection');
  selection.hidden = true;
  usage.hidden = false;
  list.setAttribute('aria-busy', 'true');
  updateDialogChrome();
  try {
    const files = await listFiles();
    if (token !== renderToken) return;
    const visible = dialog.updateFilters(files);
    const filtered = visible.length !== files.length;
    list.parentElement.querySelector('.file-columns')?.remove();
    list.replaceChildren();
    list.classList.toggle('is-empty', !visible.length);
    list.setAttribute('role', visible.length ? 'list' : 'presentation');
    if (!visible.length) list.append(emptyState(filtered));
    else renderRows(list, groupFiles(visible).flatMap(group => group.items));
    if (filtered) {
      usage.textContent = t(`Показано ${visible.length} из ${files.length}`, `Showing ${visible.length} of ${files.length}`);
      return;
    }
    const total = files.reduce((sum, item) => sum + (Number(item.size) || 0), 0);
    let budget = 0;
    try {
      budget = await filesBudget();
    } catch {
      budget = 0;
    }
    if (token !== renderToken) return;
    usage.textContent = files.length
      ? t(
        `Занято ${formatBytes(total, 'ru')}${budget ? ` из ${formatBytes(budget, 'ru')}` : ''} · ${pluralFiles(files.length)}`,
        `${formatBytes(total, 'en')}${budget ? ` of ${formatBytes(budget, 'en')}` : ''} used · ${pluralFiles(files.length)}`,
      )
      : t('Файлы хранятся локально и не занимают сервер.', 'Files are local and use no server space.');
  } catch (error) {
    if (token !== renderToken) return;
    list.parentElement.querySelector('.file-columns')?.remove();
    list.replaceChildren();
    list.classList.remove('is-empty');
    const message = document.createElement('p');
    message.className = 'files-error';
    message.textContent = errorText(error);
    list.append(message);
    usage.textContent = '';
  } finally {
    if (token === renderToken) list.removeAttribute('aria-busy');
  }
}

async function removeItem(item) {
  let blob = null;
  try {
    blob = await getFileBlob(item.id);
    await deleteFiles([item.id]);
  } catch {
    showFilesToast(errorText(new FilesError('storage')));
    return;
  }
  await refreshFilesUI();
  if (!blob) return;
  showFilesToast(t('Файл удалён', 'File deleted'), t('Отменить', 'Undo'), () => {
    void saveFiles([{
      blob,
      filename: item.filename,
      kind: item.kind,
      mime: item.mime,
      metadata: item.metadata,
    }], {
      sourceTool: item.sourceTool,
      batchId: item.batchId,
      createdAt: item.createdAt,
    }).then(() => refreshFilesUI()).catch((error) => showFilesToast(errorText(error)));
  });
}

async function removeSelected(items) {
  const message = t(
    `Удалить ${pluralFiles(items.length)} из «Файлов»?`,
    `Delete ${pluralFiles(items.length)} from Files?`,
  );
  if (!window.confirm(message)) return;
  try {
    await deleteFiles(items.map(item => item.id));
  } catch {
    showFilesToast(errorText(new FilesError('storage')));
    return;
  }
  await refreshFilesUI();
  showFilesToast(t('Файлы удалены', 'Files deleted'));
}

async function openInTool(items, tool) {
  try {
    const outputs = [];
    for (const item of items) {
      const blob = await getFileBlob(item.id);
      if (!blob) throw new FilesError('blob');
      outputs.push({ blob, filename: item.filename, kind: item.kind, mime: item.mime });
    }
    const { navigate } = await import('./nav.js');
    closeFilesUI();
    const url = new URL(withSiteBase(routeFor(tool, lang()), currentSiteBase()), location.origin);
    const opened = await navigate(url, { outputs, sourceTool: items[0].sourceTool || '' });
    if (!opened) throw new Error('open');
  } catch {
    showFilesToast(t('Не удалось открыть инструмент. Файлы остались в «Файлах».', 'Could not open the tool. The files are still in Files.'));
  }
}

export function showFilesToast(message, actionLabel = '', action = null) {
  if (!toast) {
    toast = document.createElement('div');
    toast.className = 'files-toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
  }
  const host = dialog?.open ? dialog : document.documentElement;
  if (toast.parentElement !== host) host.append(toast);
  toast.replaceChildren();
  const text = document.createElement('span');
  text.className = 'files-toast__text';
  text.textContent = message;
  toast.append(text);
  if (actionLabel && action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'files-toast__action';
    button.textContent = actionLabel;
    button.addEventListener('click', () => {
      hideToast();
      action();
    });
    toast.append(button);
  }
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 7000);
}

function hideToast() {
  clearTimeout(toastTimer);
  if (toast) toast.hidden = true;
}

export function confirmLargeSave(total, en = lang() === 'en') {
  if (total < LARGE_FILE_BYTES) return Promise.resolve(true);
  return new Promise((resolve) => {
    const box = document.createElement('dialog');
    box.className = 'files-confirm';
    box.setAttribute('aria-labelledby', 'filesConfirmTitle');
    const title = document.createElement('h2');
    title.id = 'filesConfirmTitle';
    title.textContent = en ? 'Save a large file?' : 'Сохранить большой файл?';
    const text = document.createElement('p');
    text.textContent = en
      ? `${formatBytes(total, 'en')} will be copied into this browser. It may take a moment and use a lot of space.`
      : `${formatBytes(total, 'ru')} будет скопирован в этот браузер. Это может занять время и много места.`;
    const actions = document.createElement('div');
    actions.className = 'files-confirm__actions';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'button button--ghost';
    cancel.textContent = en ? 'Cancel' : 'Отмена';
    const confirm = document.createElement('button');
    confirm.type = 'button';
    confirm.className = 'button button--primary';
    confirm.textContent = en ? 'Save' : 'Сохранить';
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      box.close();
      box.remove();
      resolve(value);
    };
    cancel.addEventListener('click', () => finish(false));
    confirm.addEventListener('click', () => finish(true));
    box.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish(false);
    });
    box.addEventListener('click', (event) => {
      if (event.target === box) finish(false);
    });
    actions.append(cancel, confirm);
    box.append(title, text, actions);
    document.documentElement.append(box);
    box.showModal();
    cancel.focus();
  });
}

export function initFilesUI() {
  if (!isFilesSupported()) return;
  ensureHeaderButton();
  createDialog();
  updateDialogChrome();
  if (!subscribed) {
    subscribed = true;
    subscribe(() => { void refreshFilesUI(); });
  }
  void refreshFilesUI();
}

export function initFiles() {
  initFilesUI();
}
