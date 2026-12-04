/** Shared controller for the two guided scenario pages. */

import { initLanguage } from './lang.js';
import { makeIcon } from './icons.js';
import { bindFilePicker, setToolState } from './tool-ui.js';
import {
  MAX_PDF_BYTES,
  MAX_PDF_FILES,
  MAX_PDF_PAGES,
  inspectPdf,
} from './pdf-tools.js';
import { MAX_FILES, formatFileSize, triggerDownload } from './image-tools.js';
import { readPhotoFiles } from './image-batch-ui.js';
import { buildBlobZip } from './zip.js';
import {
  SCENARIO_PAGES,
  activeScenario,
  clearScenario,
  finalOutputs,
  navigateToCurrentStep,
  scenarioStepStatus,
  startScenario,
  stepLabel,
} from './scenario-context.js';

export function initScenarioPage({
  id,
  allowsPdf = false,
  plan = [],
  limits,
}) {
  const IS_EN = String(document.documentElement.lang || 'ru').toLowerCase().startsWith('en');
  const t = (ru, en) => (IS_EN ? en : ru);
  const $ = (elementId) => document.getElementById(elementId);
  const el = {
    fileInput: $('fileInput'),
    dropzone: $('dropzone'),
    clearAll: $('clearAll'),
    fileStatus: $('fileStatus'),
    fileErrors: $('fileErrors'),
    startBtn: $('startBtn'),
    resumeBtn: $('resumeBtn'),
    resetBtn: $('resetBtn'),
    stepList: $('stepList'),
    scenarioStatus: $('scenarioStatus'),
    summary: $('summary'),
    summaryList: $('summaryList'),
    summaryMeta: $('summaryMeta'),
    downloadZipBtn: $('downloadZipBtn'),
    summaryEmpty: $('summaryEmpty'),
    notice: $('scenarioNotice'),
  };
  const pageBody = el.dropzone.closest('body');
  const state = {
    items: [],
    errors: [],
    busy: false,
    generation: 0,
    zipRun: null,
  };

  const showSelected = bindFilePicker(el.fileInput, el.dropzone, addFiles, {
    blocked: () => state.busy,
    limits,
  });

  initLanguage();
  el.clearAll.addEventListener('click', () => {
    resetAll();
    el.fileInput.focus();
  });
  el.startBtn.addEventListener('click', start);
  el.resumeBtn.addEventListener('click', () => navigateToCurrentStep());
  el.resetBtn.addEventListener('click', resetAll);
  el.downloadZipBtn.addEventListener('click', downloadZip);
  document.addEventListener('miniservices:navigated', () => {
    if (document.body === pageBody) render();
  });
  render();

  async function addFiles(files) {
    if (state.busy) return;
    const generation = state.generation;
    const isPdf = (file) => file.type === 'application/pdf' ||
      /\.pdf$/i.test(file.name || '');
    const pdfCount = files.filter(isPdf).length;
    if (!allowsPdf && pdfCount) {
      state.errors = [t('Здесь нужны фотографии, а не PDF.', 'This scenario needs photos, not PDFs.')];
      render();
      return;
    }
    if (allowsPdf && pdfCount && pdfCount !== files.length) {
      state.errors = [t(
        'Выберите либо фотографии, либо PDF, но не смешивайте их в одном сценарии.',
        'Choose either photos or PDFs, not a mix in one scenario.',
      )];
      render();
      return;
    }
    state.errors = [];
    state.busy = true;
    setStatus(t('Проверяем файлы…', 'Checking files…'));
    render();
    try {
      if (pdfCount) {
        const errors = [];
        const added = [];
        let totalBytes = 0;
        let totalPages = 0;
        for (const [index, file] of files.entries()) {
          if (generation !== state.generation) return;
          if (added.length >= MAX_PDF_FILES) {
            errors.push(t(
              `Можно не больше ${MAX_PDF_FILES} PDF.`,
              `Up to ${MAX_PDF_FILES} PDFs are allowed.`,
            ));
            break;
          }
          try {
            if (file.size > MAX_PDF_BYTES) throw new Error('size');
            if (totalBytes + file.size > MAX_PDF_BYTES) throw new Error('total');
            const info = await inspectPdf(file);
            if (totalPages + info.pageCount > MAX_PDF_PAGES) throw new Error('pages');
            totalBytes += file.size;
            totalPages += info.pageCount;
            added.push({
              name: file.name,
              blob: file,
              sizeBytes: file.size,
              kind: 'pdf',
              pageCount: info.pageCount,
            });
          } catch (error) {
            const code = error?.code || error?.message;
            errors.push(`${file.name}: ${
              code === 'size' || code === 'total'
                ? t('файл больше 100 МиБ', 'the file is larger than 100 MiB')
                : code === 'pages'
                  ? t('в сумме больше 200 страниц', 'more than 200 pages in total')
                  : t('PDF повреждён или защищён паролем', 'the PDF is damaged or password-protected')
            }.`);
          }
          setStatus(t(`Проверяем PDF: ${index + 1} из ${files.length}…`, `Checking PDFs: ${index + 1} of ${files.length}…`));
        }
        state.items = added;
        state.errors = errors;
      } else {
        const read = await readPhotoFiles(files, {
          currentCount: 0,
          maxFiles: MAX_FILES,
          isCurrent: () => generation === state.generation,
          en: IS_EN,
          onProgress: (done, total) => setStatus(
            t(`Читаем файлы: ${done} из ${total}…`, `Reading files: ${done} of ${total}…`),
          ),
        });
        if (generation !== state.generation) return;
        state.items = read.added.map((item) => ({
          name: item.name,
          blob: item.blob,
          sizeBytes: item.sizeBytes,
          kind: 'image',
          width: item.widthPx,
          height: item.heightPx,
        }));
        state.errors = read.errors;
        if (read.skipped) {
          state.errors.push(t(
            `Добавлено только ${read.accepted}: всего можно ${MAX_FILES} файлов.`,
            `Only ${read.accepted} added: the limit is ${MAX_FILES} files.`,
          ));
        }
      }
      if (state.items.length) {
        setStatus(t(`Файлов выбрано: ${state.items.length}.`, `Files selected: ${state.items.length}.`), 'is-success');
      } else {
        setStatus('');
      }
    } finally {
      if (generation === state.generation) {
        state.busy = false;
        render();
      }
    }
  }

  function setStatus(message, kind = '') {
    el.fileStatus.textContent = message;
    el.fileStatus.classList.toggle('is-success', kind === 'is-success');
    el.fileStatus.classList.toggle('is-error', kind === 'is-error');
  }

  function renderErrors() {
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

  function renderSteps() {
    const scenario = activeScenario();
    const steps = scenario?.id === id ? scenario.steps : plan;
    el.stepList.replaceChildren();
    steps.forEach((stepInfo, index) => {
      const item = document.createElement('li');
      const status = scenario?.id === id ? scenarioStepStatus(index) : 'pending';
      item.className = 'scenario-step';
      item.dataset.status = status;
      const number = document.createElement('span');
      number.className = 'scenario-step__num';
      number.textContent = String(index + 1);
      const text = document.createElement('span');
      text.className = 'scenario-step__text';
      const title = document.createElement('strong');
      title.textContent = scenario?.id === id
        ? stepLabel(stepInfo, IS_EN ? 'en' : 'ru')
        : (IS_EN ? stepInfo.en : stepInfo.ru);
      const note = document.createElement('span');
      note.textContent = status === 'done'
        ? t('готово', 'done')
        : status === 'skipped'
          ? t('пропущено', 'skipped')
          : status === 'current'
            ? t('текущий шаг', 'current step')
            : (stepInfo.optional ? t('необязательный', 'optional') : t('обязательный', 'required'));
      text.append(title, note);
      item.append(number, text);
      el.stepList.append(item);
    });
  }

  function outputName(output) {
    return output.filename || output.name || t('файл', 'file');
  }

  function renderSummary() {
    const scenario = activeScenario();
    const same = scenario?.id === id;
    el.resumeBtn.hidden = !same || scenario.finished;
    el.resetBtn.hidden = !same;
    if (!same) {
      el.summary.hidden = true;
      el.summaryEmpty.hidden = false;
      el.scenarioStatus.textContent = t(
        'Выберите файлы и начните сценарий. Цепочка хранится только до перезагрузки вкладки.',
        'Choose files and start the scenario. The chain lasts only until the tab reloads.',
      );
      return;
    }
    el.summary.hidden = false;
    el.summaryEmpty.hidden = true;
    el.scenarioStatus.textContent = scenario.finished
      ? t('Сценарий завершён. Скачайте итоговые файлы.', 'Scenario finished. Download the final files.')
      : t(
          `Сценарий начат. Текущий шаг: ${scenario.index + 1} из ${scenario.steps.length}.`,
          `Scenario started. Current step: ${scenario.index + 1} of ${scenario.steps.length}.`,
        );
    const outputs = scenario.finished ? finalOutputs() : [];
    el.summaryList.replaceChildren();
    el.summaryMeta.textContent = '';
    el.downloadZipBtn.hidden = outputs.length < 2;
    if (!scenario.finished) {
      el.summaryList.hidden = true;
      return;
    }
    el.summaryList.hidden = false;
    const total = outputs.reduce((sum, output) => sum + (output.blob?.size || 0), 0);
    el.summaryMeta.textContent = t(
      `${outputs.length} ${outputs.length === 1 ? 'файл' : 'файлов'} · ${formatFileSize(total, 'ru')}`,
      `${outputs.length} ${outputs.length === 1 ? 'file' : 'files'} · ${formatFileSize(total, 'en')}`,
    );
    for (const output of outputs) {
      const row = document.createElement('div');
      row.className = 'batch-row';
      const main = document.createElement('div');
      main.className = 'batch-row__main';
      const name = document.createElement('strong');
      name.textContent = outputName(output);
      const meta = document.createElement('div');
      meta.className = 'batch-row__weights';
      meta.textContent = formatFileSize(output.blob?.size || 0, IS_EN ? 'en' : 'ru');
      main.append(name, meta);
      const actions = document.createElement('div');
      actions.className = 'batch-row__actions';
      const download = document.createElement('button');
      download.type = 'button';
      download.className = 'small-download';
      download.dataset.tip = t('Скачать', 'Download');
      download.setAttribute('aria-label', t(`Скачать: ${outputName(output)}`, `Download: ${outputName(output)}`));
      download.append(makeIcon('icon-download'));
      download.addEventListener('click', () => triggerDownload(output.blob, outputName(output)));
      actions.append(download);
      row.append(main, actions);
      el.summaryList.append(row);
    }
  }

  function render() {
    showSelected(state.items.length > 0 || activeScenario()?.id === id);
    renderErrors();
    renderSteps();
    renderSummary();
    el.startBtn.disabled = !state.items.length || state.busy;
    el.startBtn.hidden = Boolean(activeScenario()?.id === id);
    el.resumeBtn.hidden = activeScenario()?.id !== id || activeScenario().finished;
    el.startBtn.textContent = t('Начать сценарий', 'Start scenario');
    setToolState(el.dropzone, {
      hasFile: state.items.length > 0,
      processing: state.busy,
      success: false,
      error: state.errors.length > 0,
    });
  }

  async function start() {
    if (state.busy || !state.items.length) return;
    const inputs = state.items.map((item) => ({
      blob: item.blob,
      filename: item.name,
      kind: item.kind,
      mime: item.kind === 'pdf' ? 'application/pdf' : item.blob.type,
      metadata: item.kind === 'pdf'
        ? { pageCount: item.pageCount }
        : { width: item.width, height: item.height },
    }));
    startScenario({
      id,
      lang: IS_EN ? 'en' : 'ru',
      inputs,
      page: SCENARIO_PAGES[id],
    });
    state.items = [];
    state.errors = [];
    el.fileInput.value = '';
    render();
    await navigateToCurrentStep();
  }

  function resetAll() {
    state.generation += 1;
    clearScenario();
    state.items = [];
    state.errors = [];
    state.busy = false;
    state.zipRun = null;
    el.fileInput.value = '';
    setStatus('');
    render();
    el.fileInput.focus();
  }

  async function downloadZip() {
    if (state.zipRun) return;
    const outputs = finalOutputs();
    if (outputs.length < 2) return;
    const run = {};
    state.zipRun = run;
    el.downloadZipBtn.disabled = true;
    try {
      const archive = await buildBlobZip(outputs.map((output) => ({
        name: outputName(output),
        blob: output.blob,
      })));
      if (state.zipRun !== run) return;
      triggerDownload(archive, t('miniServices-scenariy.zip', 'miniServices-scenario.zip'));
    } finally {
      if (state.zipRun === run) {
        state.zipRun = null;
        el.downloadZipBtn.disabled = false;
      }
    }
  }
}
