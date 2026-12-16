/**
 * Header shelf UI.
 *
 * The button is injected into the current header and the dialog lives outside
 * <body>, so client-side navigation can replace the page without losing the
 * shelf window or its focus handling.
 */

import {
  FilesError,
  deleteBatch,
  deleteFile,
  filesBudget,
  filesCount,
  formatBytes,
  formatFileDate,
  getFileBlob,
  groupFiles,
  isFilesSupported,
  listFiles,
  renameFile,
  renamedFilename,
  splitFilename,
  saveFiles,
  subscribe,
  toolAcceptsKind,
  clearFiles,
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

const lang = () => (String(document.documentElement.lang || 'ru').toLowerCase().startsWith('en') ? 'en' : 'ru');
const t = (ru, en) => (lang() === 'en' ? en : ru);

function iconHref(id) {
  return `${currentSiteBase()}${ICON}#${id}`;
}

function icon(id, className = '') {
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

function iconForKind(kind) {
  switch (kind) {
    case 'image':
    case 'heif':
      return 'icon-picture';
    case 'pdf':
      return 'catalog-icon-pdf-jpg';
    case 'video':
    case 'gif':
      return 'catalog-icon-video-convert';
    case 'audio':
      return 'catalog-icon-video-convert';
    case 'text':
      return 'catalog-icon-subtitles';
    default:
      return 'icon-folder-open';
  }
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
  button.append(icon('icon-folder-open'));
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
  const label = t('Файлы', 'Files');
  headerButton.setAttribute('data-tip', label);
  headerButton.setAttribute('aria-label', count > 0
    ? t(`${label}: ${pluralFiles(count)}`, `${label}: ${pluralFiles(count)}`)
    : label);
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
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'button button--quiet files-clear';
  clear.append(icon('icon-trash'));
  const clearLabel = document.createElement('span');
  clearLabel.textContent = t('Очистить файлы', 'Clear files');
  clear.append(clearLabel);
  clear.addEventListener('click', () => void clearAll());
  foot.append(usage, clear);

  dialog.append(head, body, foot);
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
  dialog.querySelector('.files-dialog__note').textContent = t(
    'Хранятся только в этом браузере, не на сервере. Браузер может удалить их при очистке данных.',
    'Stored only in this browser, not on a server. The browser may clear them when site data is removed.',
  );
  const close = dialog.querySelector('.files-dialog__head .icon-button');
  close.setAttribute('aria-label', t('Закрыть', 'Close'));
  close.setAttribute('data-tip', t('Закрыть', 'Close'));
  const clear = dialog.querySelector('.files-clear span');
  clear.textContent = t('Очистить файлы', 'Clear files');
}

export async function openFilesDialog() {
  if (!isFilesSupported()) return;
  createDialog();
  if (dialog.open) return;
  updateDialogChrome();
  await renderList();
  if (!dialog.open) {
    dialog.showModal();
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
  let count = 0;
  try {
    count = await filesCount();
  } catch {
    count = 0;
  }
  updateHeaderButton(count);
  if (dialog?.open) await renderList();
}

function emptyState() {
  const wrap = document.createElement('div');
  wrap.className = 'files-empty';
  wrap.append(icon('icon-folder-open'));
  const title = document.createElement('strong');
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

function itemTargets(item) {
  const current = currentToolId();
  return TOOL_REGISTRY.filter((tool) => tool.id !== current && acceptsSavedFile(tool, item));
}

function batchTargets(group) {
  const current = currentToolId();
  return TOOL_REGISTRY.filter((tool) => tool.id !== current &&
    group.items.every((item) => acceptsSavedFile(tool, item)));
}

function targetButton(tool, onOpen) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'button button--ghost button--small files-target';
  button.append(icon(tool.icon || 'icon-folder-open'));
  const label = document.createElement('span');
  label.textContent = toolName(tool);
  button.append(label);
  button.addEventListener('click', onOpen);
  return button;
}

function openTargets(targets, payload, isGroup = false) {
  const wrap = document.createElement('details');
  wrap.className = 'files-open';
  const summary = document.createElement('summary');
  summary.className = 'files-open__summary';
  summary.append(icon('icon-chevron-down'));
  const label = document.createElement('span');
  label.textContent = isGroup
    ? t('Открыть все в…', 'Open all in…')
    : t('Открыть в…', 'Open in…');
  summary.append(label);
  wrap.append(summary);
  const panel = document.createElement('div');
  panel.className = 'files-targets';
  if (!targets.length) {
    const help = document.createElement('p');
    help.className = 'help';
    help.textContent = t('Нет совместимых инструментов для этого типа.', 'No compatible tools for this type.');
    panel.append(help);
  } else {
    for (const tool of targets) {
      panel.append(targetButton(tool, () => {
        if (isGroup) void openGroupInTool(payload, tool);
        else void openItemInTool(payload, tool);
      }));
    }
  }
  wrap.append(panel);
  return wrap;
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

function metaLine(item) {
  return [
    formatBytes(item.size, lang()),
    toolName(toolById(item.sourceTool)),
    formatFileDate(item.createdAt, lang()),
  ].filter(Boolean).join(' · ');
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

export function createRenameButton(getNames, apply, itemName = '') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = (itemName ? 'icon-button' : 'button button--ghost') + ' rename-file';
  button.setAttribute('aria-haspopup', 'dialog');
  button.append(icon('icon-rename'));
  const label = t('Переименовать', 'Rename');
  if (itemName) {
    button.setAttribute('aria-label', label + ' ' + itemName);
    button.dataset.tip = label;
  } else {
    button.append(label);
  }
  button.onclick = () => {
    const names = getNames();
    if (names.length) openRenameDialog(names, async filenames => {
      await apply(filenames);
      if (!itemName) {
        showFilesToast(filenames.length === 1
          ? t(`Новое имя — ${filenames[0]}`, `Renamed to ${filenames[0]}`)
          : t('Имена обновлены', 'File names updated'));
      }
    });
  };
  return button;
}

function itemRow(item) {
  const row = document.createElement('div');
  row.className = 'files-item';
  row.dataset.id = item.id;

  const mark = document.createElement('span');
  mark.className = 'files-item__icon';
  mark.append(icon(iconForKind(item.kind)));

  const text = document.createElement('div');
  text.className = 'files-item__text';
  const name = document.createElement('strong');
  name.textContent = item.filename;
  name.title = item.filename;
  const meta = document.createElement('span');
  meta.textContent = metaLine(item);
  text.append(name, meta);

  const actions = document.createElement('div');
  actions.className = 'files-item__actions';
  const download = document.createElement('button');
  download.type = 'button';
  download.className = 'icon-button';
  download.setAttribute('aria-label', t(`Скачать ${item.filename}`, `Download ${item.filename}`));
  download.setAttribute('data-tip', t('Скачать', 'Download'));
  download.append(icon('icon-download'));
  download.addEventListener('click', () => void downloadItem(item));
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'icon-button icon-button--danger';
  remove.setAttribute('aria-label', t(`Удалить ${item.filename}`, `Delete ${item.filename}`));
  remove.setAttribute('data-tip', t('Удалить', 'Delete'));
  remove.append(icon('icon-trash'));
  remove.addEventListener('click', () => void removeItem(item));
  const rename = createRenameButton(() => [item.filename], async ([filename]) => {
    await renameFile(item.id, item.filename, filename);
    showFilesToast(t('Файл переименован', 'File renamed'));
  }, item.filename);
  actions.append(download, rename, remove);

  row.append(mark, text, actions);
  row.append(openTargets(itemTargets(item), item));
  return row;
}

function groupRow(group) {
  if (group.items.length === 1) return itemRow(group.items[0]);
  const details = document.createElement('details');
  details.className = 'files-group';
  details.dataset.batch = group.batchId;
  const summary = document.createElement('summary');
  summary.className = 'files-group__summary';
  const mark = document.createElement('span');
  mark.className = 'files-group__icon';
  mark.append(icon(iconForKind(group.items[0].kind)));
  const text = document.createElement('span');
  text.className = 'files-group__text';
  const title = document.createElement('strong');
  title.textContent = pluralFiles(group.items.length);
  const meta = document.createElement('span');
  meta.textContent = [
    formatBytes(group.totalSize, lang()),
    toolName(toolById(group.sourceTool)),
    formatFileDate(group.createdAt, lang()),
  ].filter(Boolean).join(' · ');
  text.append(title, meta);
  const chevron = document.createElement('span');
  chevron.className = 'files-group__chevron';
  chevron.append(icon('icon-chevron-down'));
  summary.append(mark, text, chevron);
  details.append(summary);

  const body = document.createElement('div');
  body.className = 'files-group__body';
  for (const item of group.items) body.append(itemRow(item));

  const groupActions = document.createElement('div');
  groupActions.className = 'files-group__actions';
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'button button--quiet';
  remove.append(icon('icon-trash'));
  const removeLabel = document.createElement('span');
  removeLabel.textContent = t('Удалить группу', 'Delete group');
  remove.append(removeLabel);
  remove.addEventListener('click', () => void removeGroup(group));
  groupActions.append(remove);
  body.append(groupActions);

  const targets = batchTargets(group);
  if (targets.length) body.append(openTargets(targets, group, true));
  details.append(body);
  return details;
}

async function renderList() {
  if (!dialog) return;
  const token = ++renderToken;
  const list = dialog.querySelector('#filesList');
  const usage = dialog.querySelector('#filesUsage');
  const clear = dialog.querySelector('.files-clear');
  list.setAttribute('aria-busy', 'true');
  updateDialogChrome();
  try {
    const files = await listFiles();
    if (token !== renderToken) return;
    const groups = groupFiles(files);
    const openGroups = new Set([...list.querySelectorAll('.files-group[open]')].map(row => row.dataset.batch));
    list.replaceChildren();
    list.classList.toggle('is-empty', !groups.length);
    if (!groups.length) list.append(emptyState());
    else for (const group of groups) {
      const row = groupRow(group);
      if (openGroups.has(group.batchId)) row.open = true;
      list.append(row);
    }
    const total = files.reduce((sum, item) => sum + (Number(item.size) || 0), 0);
    let budget = 0;
    try {
      budget = await filesBudget();
    } catch {
      budget = 0;
    }
    usage.textContent = files.length
      ? t(
        `Занято ${formatBytes(total, 'ru')}${budget ? ` из ${formatBytes(budget, 'ru')}` : ''} · ${pluralFiles(files.length)}`,
        `${formatBytes(total, 'en')}${budget ? ` of ${formatBytes(budget, 'en')}` : ''} used · ${pluralFiles(files.length)}`,
      )
      : t('Файлы хранятся локально и не занимают сервер.', 'Files are local and use no server space.');
    clear.disabled = !files.length;
  } catch (error) {
    if (token !== renderToken) return;
    list.replaceChildren();
    list.classList.remove('is-empty');
    const message = document.createElement('p');
    message.className = 'files-error';
    message.textContent = errorText(error);
    list.append(message);
    usage.textContent = '';
    clear.disabled = true;
  } finally {
    if (token === renderToken) list.removeAttribute('aria-busy');
  }
}

async function removeItem(item) {
  let blob = null;
  try {
    blob = await getFileBlob(item.id);
    await deleteFile(item.id);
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

async function removeGroup(group) {
  const message = t(
    `Удалить ${pluralFiles(group.items.length)} из «Файлов»?`,
    `Delete ${pluralFiles(group.items.length)} from Files?`,
  );
  if (!window.confirm(message)) return;
  try {
    await deleteBatch(group.batchId);
  } catch {
    showFilesToast(errorText(new FilesError('storage')));
    return;
  }
  await refreshFilesUI();
  showFilesToast(t('Группа удалена', 'Group deleted'));
}

async function clearAll() {
  const message = t('Удалить все файлы из «Файлов»? Скачанные копии останутся.', 'Delete all files from Files? Downloaded copies stay.');
  if (!window.confirm(message)) return;
  try {
    await clearFiles();
  } catch {
    showFilesToast(errorText(new FilesError('storage')));
    return;
  }
  await refreshFilesUI();
  showFilesToast(t('Файлы очищены', 'Files cleared'));
}

async function openItemInTool(item, tool) {
  try {
    const blob = await getFileBlob(item.id);
    if (!blob) throw new FilesError('blob');
    const { navigate } = await import('./nav.js');
    closeFilesUI();
    const url = new URL(withSiteBase(routeFor(tool, lang()), currentSiteBase()), location.origin);
    const opened = await navigate(url, {
      outputs: [{ blob, filename: item.filename, kind: item.kind, mime: item.mime }],
      sourceTool: item.sourceTool || '',
    });
    if (!opened) throw new Error('open');
  } catch {
    showFilesToast(t('Не удалось открыть инструмент. Файл остался в «Файлах».', 'Could not open the tool. The file is still in Files.'));
  }
}

async function openGroupInTool(group, tool) {
  try {
    const outputs = [];
    for (const item of group.items) {
      const blob = await getFileBlob(item.id);
      if (!blob) throw new FilesError('blob');
      outputs.push({ blob, filename: item.filename, kind: item.kind, mime: item.mime });
    }
    const { navigate } = await import('./nav.js');
    closeFilesUI();
    const url = new URL(withSiteBase(routeFor(tool, lang()), currentSiteBase()), location.origin);
    const opened = await navigate(url, { outputs, sourceTool: group.sourceTool || '' });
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
