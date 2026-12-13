/**
 * The "Save to Files" action shown next to a tool's download button.
 *
 * A page registers one getter for its current result. The button reads that
 * getter each time it is clicked, so an edited result name or edited text is
 * saved exactly as it would be downloaded.
 */

import { LARGE_FILE_BYTES, saveFiles, FilesError } from './files.js';
import { confirmLargeSave, openFilesDialog, showFilesToast } from './files-ui.js';
import { toolByPath } from './tool-registry.js';
import { currentSiteBase } from './site-path.js';

const SELECTOR = '#downloadBtn, #downloadPhotoBtn, #downloadZipBtn, #downloadOriginal';
const entries = new WeakMap();

const lang = () => (String(document.documentElement.lang || 'ru').toLowerCase().startsWith('en') ? 'en' : 'ru');
const t = (ru, en) => (lang() === 'en' ? en : ru);

function folderIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `${new URL('../catalog-icons.svg', import.meta.url).href}#icon-folder-open`);
  svg.append(use);
  return svg;
}

function currentToolId() {
  const base = currentSiteBase();
  let path = location.pathname;
  if (base !== '/' && path.startsWith(base)) path = `/${path.slice(base.length)}`;
  return toolByPath(path)?.id || '';
}

function safeOutputs(getOutputs) {
  try {
    const outputs = getOutputs?.();
    return Array.isArray(outputs) ? outputs.filter((output) => output?.blob instanceof Blob) : [];
  } catch {
    return [];
  }
}

function signature(outputs) {
  return outputs.map((output) => [
    output.filename || output.name || '',
    output.blob?.size || 0,
    output.kind || '',
  ].join(':')).join('|');
}

function errorText(error) {
  const code = error instanceof FilesError ? error.code : '';
  const messages = {
    quota: t('В браузере не хватает места. Скачайте результат или удалите файлы в «Файлах».', 'The browser is out of space. Download the result or delete files in Files.'),
    budget: t('Результат не помещается в лимит «Файлов». Скачайте его или удалите старые файлы.', 'The result does not fit in the Files limit. Download it or delete older files.'),
    full: t('В «Файлах» уже 100 файлов. Удалите лишние и повторите.', 'Files already holds 100 items. Delete some and retry.'),
    empty: t('Сначала дождитесь результата.', 'Wait for the result first.'),
    blob: t('У результата нет файла для сохранения.', 'The result has no file to save.'),
    unsupported: t('Браузер не поддерживает локальное хранилище.', 'This browser does not support local storage.'),
    storage: t('Не удалось сохранить файл в браузере.', 'Could not save the file in the browser.'),
  };
  return messages[code] || t('Не удалось сохранить результат.', 'Could not save the result.');
}

function makeButton(getOutputs, { className = 'button button--ghost' } = {}) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `${className} save-to-files`;
  button.append(folderIcon());
  const label = document.createElement('span');
  button.append(label);

  let saved = '';
  let saving = false;

  function refresh() {
    const outputs = safeOutputs(getOutputs);
    if (!outputs.length) {
      button.hidden = true;
      return;
    }
    button.hidden = false;
    button.disabled = saving;
    const current = signature(outputs);
    if (saved && saved === current) {
      label.textContent = t('В файлах', 'In Files');
      button.dataset.state = 'saved';
      button.setAttribute('aria-label', t('Открыть файлы', 'Open Files'));
    } else {
      label.textContent = saving ? t('Сохраняем…', 'Saving…') : t('Сохранить в файлы', 'Save to Files');
      button.dataset.state = 'ready';
      button.setAttribute('aria-label', label.textContent);
    }
  }

  async function save() {
    const outputs = safeOutputs(getOutputs);
    if (!outputs.length) {
      showFilesToast(errorText(new FilesError('empty')));
      return;
    }
    const total = outputs.reduce((sum, output) => sum + (output.blob?.size || 0), 0);
    if (total >= LARGE_FILE_BYTES) {
      const accepted = await confirmLargeSave(total);
      if (!accepted) return;
    }
    saving = true;
    refresh();
    try {
      await saveFiles(outputs, { sourceTool: currentToolId() });
      saved = signature(outputs);
      showFilesToast(t('Сохранено в файлы', 'Saved to Files'), t('Открыть', 'Open'), () => {
        void openFilesDialog();
      });
    } catch (error) {
      showFilesToast(errorText(error));
    } finally {
      saving = false;
      refresh();
    }
  }

  button.addEventListener('click', () => {
    if (saved && saved === signature(safeOutputs(getOutputs))) void openFilesDialog();
    else void save();
  });

  refresh();
  return {
    button,
    refresh,
    resetSaveState() {
      saved = '';
      refresh();
    },
  };
}

/** A standalone save button for result blocks that build their own actions. */
export function createSaveButton(getOutputs, options = {}) {
  const action = makeButton(getOutputs, options);
  action.button.resetSaveState = action.resetSaveState;
  return action.button;
}

/**
 * Insert the save action next to the main download button on this page.
 * Safe to call more than once; later calls only replace the result getter.
 */
export function registerResultAction(getOutputs) {
  const body = document.body;
  if (!body) return null;
  const existing = entries.get(body);
  if (existing) {
    existing.getOutputs = getOutputs;
    existing.refresh();
    return existing.button;
  }
  const anchor = body.querySelector(SELECTOR);
  if (!anchor) return null;
  const action = makeButton(getOutputs);
  anchor.after(action.button);

  let frame = 0;
  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      action.refresh();
    });
  };
  const observer = new MutationObserver(schedule);
  observer.observe(body, {
    attributes: true,
    attributeFilter: ['data-tool-state', 'data-has-file'],
  });
  observer.observe(anchor, {
    attributes: true,
    attributeFilter: ['hidden', 'disabled'],
  });
  body.addEventListener('input', schedule);
  body.addEventListener('change', schedule);

  const entry = {
    getOutputs,
    button: action.button,
    refresh: action.refresh,
  };
  entries.set(body, entry);
  schedule();
  return action.button;
}

export { makeButton };
