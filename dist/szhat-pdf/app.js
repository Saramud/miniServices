import { bindQuickSettings } from '../shared/quick-settings.js';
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
  pdfDownloadName,
} from '../shared/pdf-tools.js';
import { runPdfOperation, runPdfWorkerTask } from '../shared/pdf-worker.js';
import {
  compressScannedToTarget,
  rasterCompress,
} from '../shared/pdf-compress.js';
import { formatPdfBytes, pdfErrorMessage, plural, setStatus } from '../shared/pdf-ui.js';
import { triggerDownload } from '../shared/image-tools.js';

if (isActiveView(import.meta.url)) {
  bindQuickSettings(document.body);

const IS_EN = String(document.documentElement.lang || 'ru').toLowerCase().startsWith('en');
const t = (ru, en) => (IS_EN ? en : ru);
const $ = (id) => document.getElementById(id);

const el = {
  fileInput: $('fileInput'),
  dropzone: $('dropzone'),
  clearAll: $('clearAll'),
  fileStatus: $('fileStatus'),
  fileErrors: $('fileErrors'),
  modes: document.querySelectorAll('input[name="compressMode"]'),
  target: $('target'),
  modeNotice: $('modeNotice'),
  compressBtn: $('compressBtn'),
  progress: $('progress'),
  processStatus: $('processStatus'),
  processError: $('processError'),
  resultEmpty: $('resultEmpty'),
  resultBody: $('resultBody'),
  resultBadge: $('resultBadge'),
  beforeOut: $('beforeOut'),
  beforeSub: $('beforeSub'),
  afterOut: $('afterOut'),
  afterSub: $('afterSub'),
  changeLabel: $('changeLabel'),
  changeOut: $('changeOut'),
  changeSub: $('changeSub'),
  resultNotice: $('resultNotice'),
  downloadBtn: $('downloadBtn'),
  continueMerge: $('continueMerge'),
  continueSplit: $('continueSplit'),
  continueOrganize: $('continueOrganize'),
  continuePdfToImage: $('continuePdfToImage'),
};
const pageBody = el.dropzone.closest('body');
const state = {
  file: null,
  info: null,
  result: null,
  busy: false,
  generation: 0,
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
  el.clearAll.addEventListener('click', () => {
    clearAll();
    el.fileInput.focus();
  });
  el.modes.forEach((input) => input.addEventListener('change', () => {
    const scan = mode() === 'scan';
    el.modeNotice.textContent = scan
      ? t('Режим сканов пересоберёт страницы как JPEG. Выделяемый текст, ссылки, формы и подписи будут потеряны.', 'Scan mode rebuilds pages as JPEG. Selectable text, links, forms and signatures will be lost.')
      : t('Структурный режим не растрирует страницы, но может не уменьшить скан. Режим сканов теряет текст и ссылки.', 'Structure mode does not rasterise pages, but it may not reduce a scan. Scan mode loses text and links.');
    invalidateResult();
  }));
  el.target.addEventListener('change', invalidateResult);
  el.compressBtn.addEventListener('click', startCompress);
  el.downloadBtn.addEventListener('click', () => {
    if (state.result) triggerDownload(state.result.blob, state.result.filename);
  });
  bindOutputAction(el.continueMerge, getOutputs, showProcessError);
  bindOutputAction(el.continueSplit, getOutputs, showProcessError);
  bindOutputAction(el.continueOrganize, getOutputs, showProcessError);
  bindOutputAction(el.continuePdfToImage, getOutputs, showProcessError);
  registerDestination(pageBody, {
    hasInputs: () => Boolean(state.file),
    busy: () => state.busy,
    canAdd: false,
    report: (text) => setStatus(el.fileStatus, text, 'is-error'),
    acceptInputs: (files) => addFile(files, { replace: true }),
  });
  registerResultAction(getOutputs, {
    rename([filename]) { state.result.filename = filename; },
  });
  initLanguage();
  render();
}

function mode() {
  for (const input of el.modes) if (input.checked) return input.value;
  return 'structure';
}

function targetBytes() {
  const mb = Number(el.target.value);
  return Number.isFinite(mb) && mb > 0 ? Math.round(mb * 1_000_000) : null;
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
    state.file = file;
    state.info = info;
    invalidateResult();
    setStatus(el.fileStatus, t(
      `Открыт PDF: ${file.name} · ${plural(info.pageCount, 'страница', 'страницы', 'страниц')}, ${formatPdfBytes(file.size, false)}.`,
      `PDF opened: ${file.name} · ${info.pageCount === 1 ? 'page' : 'pages'}, ${formatPdfBytes(file.size, true)}.`,
    ), 'is-success');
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

function invalidateResult() {
  state.result = null;
  clearProcessError();
  setStatus(el.processStatus, '');
  render();
}

function render() {
  showSelected(Boolean(state.file));
  const hasResult = Boolean(state.result);
  el.compressBtn.disabled = !state.file || state.busy;
  el.compressBtn.hidden = state.busy;
  el.compressBtn.classList.toggle('button--primary', !hasResult);
  el.compressBtn.classList.toggle('button--ghost', hasResult);
  el.compressBtn.textContent = hasResult
    ? t('Сжать снова', 'Compress again')
    : t('Сжать PDF', 'Compress PDF');
  el.progress.hidden = !state.busy;
  el.resultEmpty.hidden = Boolean(state.result);
  el.resultBody.hidden = !state.result;
  const partial = state.result && (!state.result.reached || !state.result.shrunk);
  el.resultBadge.textContent = state.busy
    ? t('Обрабатываем', 'Processing')
    : partial
      ? t('Цель не достигнута', 'Target not reached')
      : state.result
        ? t('Готово', 'Ready')
        : t('Локально', 'Local');
  setToolState(el.dropzone, {
    hasFile: Boolean(state.file),
    processing: state.busy,
    success: Boolean(state.result && state.result.reached && state.result.shrunk),
    partial,
    error: !el.fileErrors.hidden || !el.processError.hidden,
  });
  if (!state.result) {
    el.resultNotice.hidden = true;
    return;
  }
  const result = state.result;
  el.beforeOut.textContent = formatPdfBytes(result.before, IS_EN);
  el.beforeSub.textContent = t('исходный файл', 'source file');
  el.afterOut.textContent = formatPdfBytes(result.after, IS_EN);
  el.afterSub.textContent = t('новый файл', 'new file');
  const delta = result.before - result.after;
  el.changeLabel.textContent = delta >= 0
    ? t('Экономия', 'Savings')
    : t('Увеличение', 'Increase');
  el.changeOut.textContent = result.before
    ? `${Math.round(Math.abs(delta) / result.before * 100)}%`
    : '—';
  el.changeSub.textContent = formatPdfBytes(Math.abs(delta), IS_EN);
  if (!result.reached) {
    el.resultNotice.textContent = t(
      `Цель ${formatPdfBytes(result.targetBytes, false)} не достигнута. Минимальный результат: ${formatPdfBytes(result.after, false)}. Скачайте его, уменьшите набор страниц или измените цель.`,
      `The ${formatPdfBytes(result.targetBytes, true)} target was not reached. Smallest result: ${formatPdfBytes(result.after, true)}. Download it, reduce the page set or change the target.`,
    );
    el.resultNotice.hidden = false;
  } else if (!result.shrunk) {
    el.resultNotice.textContent = t(
      'Файл не уменьшился. Структурное сохранение не всегда сжимает скан; режим сканов — отдельный выбор.',
      'The file did not get smaller. Structural saving does not always shrink a scan; scan mode is a separate choice.',
    );
    el.resultNotice.hidden = false;
  } else {
    el.resultNotice.hidden = true;
  }
  for (const link of [el.continueMerge, el.continueSplit, el.continueOrganize, el.continuePdfToImage]) {
    link.hidden = state.busy;
  }
}

async function startCompress() {
  if (state.busy || !state.file) return;
  const target = targetBytes();
  const scan = mode() === 'scan';
  state.busy = true;
  state.result = null;
  clearProcessError();
  setStatus(el.processStatus, scan ? t('Готовим режим сканов…', 'Preparing scan mode…') : t('Пересохраняем структуру…', 'Re-saving structure…'));
  el.progress.max = 1;
  el.progress.value = 0;
  render();
  try {
    const bytes = new Uint8Array(await state.file.arrayBuffer());
    let output;
    if (scan) {
      if (target) {
        output = await runPdfOperation('compress-scan', () => compressScannedToTarget(bytes, {
          targetBytes: target,
          onAttempt: (attempt, attempts) => setStatus(el.processStatus, t(
            `Попытка ${attempt} из ${attempts}. Уменьшаем разрешение и качество…`,
            `Attempt ${attempt} of ${attempts}. Reducing resolution and quality…`,
          )),
          onProgress: (page, pages) => {
            el.progress.max = pages;
            el.progress.value = page;
            setStatus(el.processStatus, t(`Страница ${page} из ${pages}…`, `Page ${page} of ${pages}…`));
          },
        }));
      } else {
        output = await runPdfOperation('compress-scan', () => rasterCompress(bytes, {
          onProgress: (page, pages) => {
            el.progress.max = pages;
            el.progress.value = page;
            setStatus(el.processStatus, t(`Страница ${page} из ${pages}…`, `Page ${page} of ${pages}…`));
          },
        }));
        output.reached = true;
      }
    } else {
      output = await runPdfOperation('compress-structure', () =>
        runPdfWorkerTask('structure', { bytes }));
      output.reached = !target || output.bytes.length <= target;
    }
    const check = await inspectPdf(output.bytes);
    if (check.pageCount !== output.pageCount) throw new PdfToolError('broken');
    state.result = {
      bytes: output.bytes,
      blob: new Blob([output.bytes], { type: 'application/pdf' }),
      filename: pdfDownloadName(state.file.name, '-compressed'),
      before: bytes.byteLength,
      after: output.bytes.length,
      shrunk: output.bytes.length < bytes.byteLength,
      reached: output.reached,
      targetBytes: target,
      pageCount: output.pageCount,
    };
    setStatus(el.processStatus, t(
      `Готово: ${formatPdfBytes(state.result.after, false)}.`,
      `Ready: ${formatPdfBytes(state.result.after, true)}.`,
    ), state.result.reached && state.result.shrunk ? 'is-success' : 'is-error');
  } catch (error) {
    state.result = null;
    setStatus(el.processStatus, '');
    showProcessError(pdfErrorMessage(error, IS_EN));
  } finally {
    state.busy = false;
    render();
  }
}

function clearAll() {
  state.generation += 1;
  state.file = null;
  state.info = null;
  state.result = null;
  state.busy = false;
  el.fileInput.value = '';
  el.fileErrors.replaceChildren();
  el.fileErrors.hidden = true;
  setStatus(el.fileStatus, '');
  setStatus(el.processStatus, '');
  clearProcessError();
  render();
}

}
