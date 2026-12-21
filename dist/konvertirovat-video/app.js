import { loadFFmpeg } from '../shared/ffmpeg-engine.js';
import { acquireHeavyTask } from '../shared/heavy-task.js';
import { initLanguage } from '../shared/lang.js';
import { formatFileSize, triggerDownload } from '../shared/image-tools.js';
import { mountVideoInput } from '../shared/ffmpeg-input.js';
import { setIcon } from '../shared/icons.js';
import {
  startJob,
  updateJob,
  failJob,
  interruptJob,
  getJob,
  clearJob,
  saveInput,
  loadInput,
  clearInput,
  finishJob,
} from '../shared/jobs.js';
import {
  MAX_INPUT_BYTES,
  buildVideoArgs,
  classifyFfmpegFailure,
  fileExtension,
  formatDuration,
  normalizeOutputFormat,
  outputFileName,
  validateVideoFile,
} from './convert.js';
import { isActiveView } from '../shared/nav-guard.js';
import { registerResultAction } from '../shared/files-action.js';
import { bindFilePicker, setToolState } from '../shared/tool-ui.js';
import { deviceLimitBytes, deviceLimitReason } from '../shared/device-size.js';

if (isActiveView(import.meta.url)) {

const jobRoute = location.pathname + location.search;
const IS_EN = String(document.documentElement.lang || 'ru')
  .toLowerCase()
  .startsWith('en');
const t = (ru, en) => (IS_EN ? en : ru);
const $ = (id) => document.getElementById(id);
const INPUT_LIMIT_BYTES = deviceLimitBytes('video', {
  fallbackBytes: MAX_INPUT_BYTES,
});
const INPUT_LIMIT_MIB = Math.round(INPUT_LIMIT_BYTES / 1024 ** 2);



const el = {
  fileInput: $('fileInput'),
  dropzone: $('dropzone'),
  firstRunHint: $('firstRunHint'),
  dropSub: $('dropSub'),
  clearAll: $('clearAll'),
  selectedFile: $('selectedFile'),
  selectedName: $('selectedName'),
  selectedMeta: $('selectedMeta'),
  fileStatus: $('fileStatus'),
  fileErrors: $('fileErrors'),
  formatInputs: Array.from(
    document.querySelectorAll('input[name="outputFormat"]'),
  ),
  formatHelp: $('formatHelp'),
  convertBtn: $('convertBtn'),
  convertLabel: $('convertLabel'),
  cancelBtn: $('cancelBtn'),
  cancelLabel: $('cancelLabel'),
  processStatus: $('processStatus'),
  processError: $('processError'),
  progressBox: $('progressBox'),
  progressTrack: $('progressTrack'),
  progressBar: $('progressBar'),
  progressText: $('progressText'),
  progressPercent: $('progressPercent'),
  resultBadge: $('resultBadge'),
  resultEmpty: $('resultEmpty'),
  resultEmptyTitle: $('resultEmptyTitle'),
  resultEmptyText: $('resultEmptyText'),
  resultCard: $('resultCard'),
  resultName: $('resultName'),
  resultMeta: $('resultMeta'),
  resultStats: $('resultStats'),
  outSize: $('outSize'),
  outSizeLabel: $('outSizeLabel'),
  resolutionStat: $('resolutionStat'),
  outResolution: $('outResolution'),
  outDuration: $('outDuration'),
  downloadBtn: $('downloadBtn'),
  downloadLabel: $('downloadLabel'),
  factContainerValue: $('factContainerValue'),
  factVideo: $('factVideo'),
  factResolution: $('factResolution'),
  factAudioValue: $('factAudioValue'),
  factSource: $('factSource'),
};

// A cached tool page may finish selecting a file after nav.js has swapped the
// visible body. Always update the body that contains this page's dropzone.
const state = {
  file: null,
  fileToken: 0,
  format: normalizeOutputFormat(
    el.formatInputs.find((input) => input.checked)?.value || 'mp4',
  ),
  meta: null,
  result: null,
  busy: false,
  failed: false,
  token: 0,
  ffmpeg: null,
  progressToken: null,
  lastProgress: 0,
  logTail: [],
  jobId: '',
};

// Set while the document is unloading, so a rejected conversion is reported as
// "interrupted" rather than as a real failure.
let unloading = false;

const showSelected = bindFilePicker(el.fileInput, el.dropzone, selectFiles, {
  deviceSize: { kind: 'video', maxBytes: MAX_INPUT_BYTES },
  limits: t(
    `MOV, WebM, MKV, AVI или MP4. Один файл до ${INPUT_LIMIT_MIB} МиБ.`,
    `MOV, WebM, MKV, AVI or MP4. One file up to ${INPUT_LIMIT_MIB} MiB.`,
  ),
});

init();

function init() {
  registerResultAction(currentOutput, {
    rename([filename]) { state.result.name = filename; renderResult(); },
  });
  initLanguage();


  for (const input of el.formatInputs) {
    input.addEventListener('change', onFormatChange);
  }

  el.clearAll.addEventListener('click', () => {
    clearAll();
    el.fileInput.focus();
  });
  el.convertBtn.addEventListener('click', convert);
  el.cancelBtn.addEventListener('click', () => cancelActive());
  el.downloadBtn.addEventListener('click', downloadResult);

  window.addEventListener('pagehide', () => {
    unloading = true;
    if (state.busy) interruptJob(state.jobId);
    releaseResultUrl();
    const ffmpeg = state.ffmpeg;
    state.ffmpeg = null;
    if (ffmpeg) {
      try {
        ffmpeg.terminate();
      } catch {
        /* The page is going away; nothing else to clean up. */
      }
    }
  });

  render();
  restoreInterruptedJob();
}

async function restoreInterruptedJob() {
  const job = getJob();
  if (!job || job.tool !== 'video-convert' || job.status === 'running') return;
  if (state.file) return;
  const saved = await loadInput('video-convert');
  if (!saved || !saved.blob) return;
  const file =
    saved.blob instanceof File
      ? saved.blob
      : new File([saved.blob], saved.name || 'video', {
          type: saved.type || 'video/mp4',
        });
  selectFile(file);
  setProcessStatus(
    t(
      'Файл восстановлен. Нажмите «Конвертировать» ещё раз.',
      'The file was restored. Press Convert again.',
    ),
    'is-success',
  );
}

function selectFiles(files) {
  if (files.length > 1) {
    state.errors = [
      t(
        'Можно выбрать только один файл. Взят первый из списка.',
        'Only one file can be converted. The first one was used.',
      ),
    ];
  } else {
    state.errors = [];
  }
  selectFile(files[0]);
}

function onFormatChange(event) {
  const format = normalizeOutputFormat(event.target?.value);
  if (format === state.format) return;

  // A different output makes the previous result and progress meaningless.
  // The selected source file and its metadata stay untouched.
  state.format = format;
  state.token += 1;
  state.progressToken = null;
  if (state.busy) cancelActive({ silent: true });

  releaseResultUrl();
  state.result = null;
  state.failed = false;
  state.logTail = [];
  hideProgress();
  clearProcessError();
  setProcessStatus('');
  if (state.file) setSelectedFileStatus();
  else setFileStatus('');
  render();
}

function selectFile(file) {
  const error = validateVideoFile(file, { maxBytes: INPUT_LIMIT_BYTES });
  if (error) {
    state.errors = [fileErrorMessage(error, file)];
    renderErrors();
    updateButtons();
    setProcessStatus('');
    return;
  }

  if (state.busy) cancelActive({ silent: true });

  state.fileToken += 1;
  const fileToken = state.fileToken;
  state.file = file;
  state.meta = null;
  state.failed = false;
  state.logTail = [];
  releaseResultUrl();
  state.result = null;
  clearProcessError();
  setProcessStatus('');
  hideProgress();
  setSelectedFileStatus();
  render();
  renderErrors();

  readVideoMetadata(file).then((meta) => {
    if (fileToken !== state.fileToken || state.file !== file) return;
    state.meta = meta;
    renderFileCard();
    if (state.result?.format === 'mp3') renderResult();
  });
}

function fileErrorMessage(code, file) {
  if (code === 'format') {
    return t(
      'Поддерживаются MOV, WebM, MKV, AVI и MP4. Выберите файл с одним из этих расширений.',
      'MOV, WebM, MKV, AVI and MP4 are supported. Choose a file with one of these extensions.',
    );
  }
  if (code === 'size') {
    return t(
      `Файл больше ${INPUT_LIMIT_MIB} МиБ (${formatFileSize(file.size, 'ru')}). ${deviceLimitReason('video', { fallbackBytes: MAX_INPUT_BYTES, locale: 'ru' })} Выберите файл меньше лимита.`,
      `The file is larger than ${INPUT_LIMIT_MIB} MiB (${formatFileSize(file.size, 'en')}). ${deviceLimitReason('video', { fallbackBytes: MAX_INPUT_BYTES, locale: 'en' })} Choose a smaller file.`,
    );
  }
  return t(
    'Файл пустой. Выберите другой видеофайл.',
    'The file is empty. Choose another video file.',
  );
}

/**
 * Reads display dimensions when the browser can decode the container. This is
 * only a hint for the selected-file card; conversion does not depend on it, so
 * MOV, MKV and AVI files that Chrome cannot preview still convert normally.
 */
function readVideoMetadata(blob) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const video = document.createElement('video');
    let settled = false;
    let timer = 0;

    const finish = (meta) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolve(meta);
    };

    timer = window.setTimeout(() => finish(null), 5000);
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    video.onloadedmetadata = () => {
      const width = Number(video.videoWidth);
      const height = Number(video.videoHeight);
      const duration = Number(video.duration);
      finish(
        (width > 0 && height > 0) || (Number.isFinite(duration) && duration > 0)
          ? {
              width,
              height,
              duration: Number.isFinite(duration) ? duration : null,
            }
          : null,
      );
    };
    video.onerror = () => finish(null);
    video.src = url;
  });
}

async function convert() {
  if (!state.file || state.busy) return;
  let releaseHeavy;
  try { releaseHeavy = acquireHeavyTask('video-convert'); }
  catch { showProcessError(t('Во вкладке уже идёт тяжёлая обработка. Дождитесь её окончания или отмените её.', 'Another heavy task is running in this tab. Wait for it to finish or cancel it.')); return; }

  const token = state.token + 1;
  const format = state.format;
  const isMp3 = format === 'mp3';
  state.token = token;
  state.busy = true;
  state.failed = false;
  state.logTail = [];
  state.progressToken = null;
  state.lastProgress = 0;
  releaseResultUrl();
  state.result = null;
  clearProcessError();
  clearFileErrors();
  setProcessStatus('');
  setFileStatus(
    isMp3
      ? t(
          'Идёт извлечение звука. Дождитесь готового MP3 или отмените запуск.',
          'Audio extraction is running. Wait for the MP3 or cancel the run.',
        )
      : t(
          'Идёт конвертация. Дождитесь готового MP4 или отмените запуск.',
          'Conversion is running. Wait for the MP4 or cancel the run.',
        ),
  );
  setProgress(null, t('Загружаем локальный движок…', 'Loading the local engine…'));
  render();
  updateButtons();

  const file = state.file;
  state.jobId = startJob({
    tool: 'video-convert',
    route: jobRoute,
  });
  saveInput(file, 'video-convert');
  const inputName = `input-${token}.${fileExtension(file.name) || 'video'}`;
  const outputName = `output-${token}.${format}`;
  let ffmpeg = null;
  let input = null;

  try {
    if (!state.ffmpeg?.loaded) {
      ffmpeg = await loadFFmpeg({ onLog: onFfmpegLog, onProgress: onFfmpegProgress,
        onInstance: (instance) => { if (token !== state.token) { instance.terminate(); throw makeError('cancelled'); } state.ffmpeg = instance; } });
    } else ffmpeg = state.ffmpeg;
    if (token !== state.token) { ffmpeg.terminate(); return; }
    el.firstRunHint.hidden = true;
    setProgress(null, t('Открываем выбранный файл…', 'Opening the selected file…'));
    input = await mountVideoInput(ffmpeg, file, inputName, `/input-${token}`).catch((error) => {
      throw makeError('engine', error);
    });
    if (token !== state.token) return;

    state.progressToken = token;
    setProgress(null, isMp3 ? t('Извлекаем звук…', 'Extracting audio…') : t('Конвертируем…', 'Converting…'));
    const exitCode = await ffmpeg.exec(
      buildVideoArgs(input.path, outputName, format),
    );
    if (token !== state.token) return;
    if (exitCode !== 0) throw makeError('ffmpeg');

    state.progressToken = null;
    setProgress(null, t('Готовим файл к скачиванию…', 'Preparing the file for download…'));
    const data = await ffmpeg.readFile(outputName);
    if (token !== state.token) return;
    if (!(data instanceof Uint8Array) || data.byteLength === 0) {
      throw makeError('empty-output');
    }

    const blob = new Blob([data], {
      type: isMp3 ? 'audio/mpeg' : 'video/mp4',
    });
    const outputMeta = await readVideoMetadata(blob);
    if (token !== state.token) return;

    if (!blob.size) throw makeError('empty-output');

    const url = URL.createObjectURL(blob);
    if (token !== state.token) {
      URL.revokeObjectURL(url);
      return;
    }

    state.result = {
      token,
      format,
      blob,
      url,
      name: outputFileName(file.name, format),
      sizeBytes: blob.size,
      width: outputMeta?.width || null,
      height: outputMeta?.height || null,
      duration: outputMeta?.duration ?? null,
    };
    state.failed = false;
    setProgress(100, t('Готово: 100%', 'Done: 100%'));
    finishJob(state.jobId);
    clearInput();
    setFileStatus(
      isMp3
        ? t(
            'Звук извлечён. MP3 готов к скачиванию.',
            'Audio extracted. The MP3 is ready to download.',
          )
        : t(
            'Видео сконвертировано. MP4 готов к скачиванию.',
            'Video converted. The MP4 is ready to download.',
          ),
      'is-success',
    );
    setProcessStatus(
      isMp3
        ? t(
            'Извлечение завершено. Скачайте MP3 или замените файл.',
            'Extraction finished. Download the MP3 or choose another file.',
          )
        : t(
            'Конвертация завершена. Скачайте MP4 или замените файл.',
            'Conversion finished. Download the MP4 or choose another file.',
          ),
      'is-success',
    );
    render();
  } catch (error) {
    if (token !== state.token) return;

    let code = error?.code || 'ffmpeg';
    if (code === 'ffmpeg' || code === 'unknown') {
      code = classifyFfmpegFailure(state.logTail, format);
    }

    state.failed = true;
    hideProgress();
    setProcessStatus('');
    setFileStatus(
      isMp3
        ? t(
            'Не удалось извлечь звук. Можно повторить запуск.',
            'The audio could not be extracted. You can try again.',
          )
        : t(
            'Файл не сконвертирован. Можно повторить запуск.',
            'The file was not converted. You can try again.',
          ),
    );
    showProcessError(errorMessage(code));
    state.result = null;
    if (!unloading) failJob(state.jobId);

    // A failed WASM load leaves no usable worker. Recreate it on retry; an
    // ordinary command failure keeps the loaded engine available.
    if (
      (code === 'engine' || code === 'memory') &&
      ffmpeg &&
      state.ffmpeg === ffmpeg
    ) {
      state.ffmpeg = null;
      try {
        ffmpeg.terminate();
      } catch {
        /* Already terminated. */
      }
    }
    render();
  } finally {
    releaseHeavy();
    if (ffmpeg && state.ffmpeg === ffmpeg && ffmpeg.loaded) {
      await safeDelete(ffmpeg, outputName);
      await input?.close();
    }
    if (token === state.token) {
      state.busy = false;
      state.progressToken = null;
      render();
    }
  }
}

function makeError(code, cause) {
  const error = new Error(code);
  error.code = code;
  if (cause) error.cause = cause;
  return error;
}

function onFfmpegLog(data) {
  const message =
    typeof data === 'string' ? data : String(data?.message || data || '');
  if (!message) return;
  state.logTail.push(message);
  if (state.logTail.length > 40) state.logTail.shift();
}

function onFfmpegProgress(data) {
  if (!state.busy || state.progressToken === null) return;
  if (state.format === 'mp3' || !(state.meta?.duration > 0)) return;
  const value = Number(data?.progress);
  if (!Number.isFinite(value) || value > 1 || value < state.lastProgress) return;
  state.lastProgress = value;
  const percent = Math.round(state.lastProgress * 100);
  setProgress(
    percent,
    t(`Конвертируем… ${percent}%`, `Converting… ${percent}%`),
  );
}

async function safeDelete(ffmpeg, name) {
  try {
    await ffmpeg.deleteFile(name);
  } catch {
    /* The file may not exist after a failed command. */
  }
}

function cancelActive({ silent = false } = {}) {
  if (!state.busy) return false;

  // Invalidate every pending continuation, then terminate the worker. The
  // terminate() call rejects the in-flight load/exec promise; the token check
  // above prevents that rejection from becoming a visible error.
  state.token += 1;
  state.busy = false;
  state.progressToken = null;
  const ffmpeg = state.ffmpeg;
  state.ffmpeg = null;
  if (ffmpeg) {
    try {
      ffmpeg.terminate();
    } catch {
      /* Already terminated. */
    }
  }

  hideProgress();
  if (!silent) {
    setSelectedFileStatus();
    setProcessStatus(
      state.format === 'mp3'
        ? t(
            'Извлечение отменено. Файл остался выбранным.',
            'Extraction cancelled. The file is still selected.',
          )
        : t(
            'Конвертация отменена. Файл остался выбранным.',
            'Conversion cancelled. The file is still selected.',
          ),
    );
  }
  render();
  clearJob(state.jobId);
  clearInput();
  return true;
}


function currentOutput() {
  const result = state.result;
  if (!result || result.token !== state.token) return [];
  return [{
    blob: result.blob,
    filename: result.name,
    kind: state.format === 'mp3' ? 'audio' : 'video',
    mime: result.blob.type,
  }];
}

function downloadResult() {
  const result = state.result;
  if (!result || result.token !== state.token) return;
  triggerDownload(result.blob, result.name);
}

function clearAll() {
  cancelActive({ silent: true });
  state.fileToken += 1;
  state.file = null;
  state.meta = null;
  state.failed = false;
  state.logTail = [];
  releaseResultUrl();
  state.result = null;
  state.errors = [];
  el.fileInput.value = '';
  hideProgress();
  clearFileErrors();
  clearProcessError();
  setFileStatus('');
  setProcessStatus('');
  clearJob(state.jobId);
  clearInput();
  render();
}

function releaseResultUrl() {
  if (state.result?.url) URL.revokeObjectURL(state.result.url);
}

function render() {
  renderFormat();
  renderFileCard();
  renderResult();
  updateButtons();
}

function renderFormat() {
  const isMp3 = state.format === 'mp3';
  const formatName = isMp3 ? 'MP3' : 'MP4';

  el.formatHelp.textContent = isMp3
    ? t(
        'MP3 сохранит только первую аудиодорожку. Видео в результат не попадёт.',
        'MP3 keeps only the first audio stream. No video is included in the result.',
      )
    : t('Совместимый MP4 для телефона, браузера и телевизора.', 'Compatible MP4 for phones, browsers and TVs.');

  el.downloadLabel.textContent = t(
    `Скачать ${formatName}`,
    `Download ${formatName}`,
  );
  el.downloadBtn.dataset.tip = el.downloadLabel.textContent;
  el.cancelLabel.textContent = isMp3
    ? t('Отменить извлечение', 'Cancel extraction')
    : t('Отменить конвертацию', 'Cancel conversion');
  el.cancelBtn.dataset.tip = el.cancelLabel.textContent;
  el.outSizeLabel.textContent = t(
    `Размер ${formatName}`,
    `${formatName} size`,
  );
  el.resolutionStat.hidden = isMp3;
  el.resultStats.classList.toggle('stats--three', !isMp3);
  el.resultStats.classList.toggle('stats--two', isMp3);

  el.factContainerValue.textContent = formatName;
  el.factVideo.hidden = isMp3;
  el.factResolution.hidden = isMp3;
  el.factSource.hidden = !isMp3;
  el.factAudioValue.textContent = isMp3
    ? t('MP3 · libmp3lame · 192 кбит/с', 'MP3 · libmp3lame · 192 kbps')
    : t('AAC 128 кбит/с, если есть', 'AAC 128 kbps when present');

  el.resultEmptyTitle.textContent = isMp3
    ? t('Здесь появится готовый MP3', 'Your MP3 will appear here')
    : t('Здесь появится готовый MP4', 'Your MP4 will appear here');
  el.resultEmptyText.textContent = isMp3
    ? t(
        'Выберите один файл, проверьте параметры и нажмите «Извлечь MP3». В результат попадёт только первая аудиодорожка.',
        'Choose one file, check its details and press “Extract MP3”. Only the first audio stream is included.',
      )
    : t(
        'Выберите один файл, проверьте параметры и нажмите «Конвертировать в MP4». Прогресс, отмена и скачивание работают локально.',
        'Choose one file, check its details and press “Convert to MP4”. Progress, cancellation and download all happen locally.',
      );

  el.progressTrack.setAttribute(
    'aria-label',
    isMp3
      ? t('Прогресс извлечения звука', 'Audio extraction progress')
      : t('Прогресс конвертации', 'Conversion progress'),
  );
}

function renderFileCard() {
  const file = state.file;
  showSelected(Boolean(file));
  el.selectedFile.hidden = !file;
  el.dropSub.textContent = file
    ? t('или перетащите новый файл сюда', 'or drop a new file here')
    : t(
        'или перетащите один файл сюда',
        'or drop one file into this area',
      );

  if (!file) return;

  el.selectedName.textContent = file.name || t('видео', 'video');
  el.selectedName.title = file.name || t('видео', 'video');
  const parts = [
    (fileExtension(file.name) || 'video').toUpperCase(),
    formatFileSize(file.size, IS_EN ? 'en' : 'ru'),
  ];
  if (state.meta?.width && state.meta?.height) {
    parts.push(`${state.meta.width} × ${state.meta.height} px`);
  }
  if (state.meta?.duration) {
    parts.push(formatDuration(state.meta.duration));
  }
  el.selectedMeta.textContent = parts.join(' · ');
}

function renderResult() {
  const result = state.result;
  el.resultEmpty.hidden = Boolean(result);
  el.resultCard.hidden = !result;
  el.downloadBtn.disabled = !result;
  el.resultBadge.textContent = state.busy
    ? t('Работаем', 'Working')
    : result
      ? t('Готово', 'Ready')
      : t('Локально', 'Local');

  if (!result) {
    el.resultName.textContent = '';
    el.resultName.removeAttribute('title');
    el.resultMeta.textContent = '';
    el.outSize.textContent = '—';
    el.outResolution.textContent = '—';
    el.outDuration.textContent = '—';
    return;
  }

  el.resultName.textContent = result.name;
  el.resultName.title = result.name;
  el.resultMeta.textContent = `${result.format.toUpperCase()} · ${formatFileSize(result.sizeBytes, IS_EN ? 'en' : 'ru')}`;
  el.outSize.textContent = formatFileSize(
    result.sizeBytes,
    IS_EN ? 'en' : 'ru',
  );
  el.outResolution.textContent =
    result.width && result.height
      ? `${result.width} × ${result.height}`
      : t('авто', 'auto');
  el.outDuration.textContent = formatDuration(
    result.duration,
  );
}

function updateButtons() {
  setToolState(el.dropzone, {
    hasFile: state.file, processing: state.busy, success: state.result,
    error: state.failed || state.errors?.length,
  });
  const active = document.activeElement;
  const startWasFocused = active === el.convertBtn;
  const cancelWasFocused = active === el.cancelBtn;
  const result = Boolean(state.result);

  el.downloadBtn.hidden = !result;
  el.downloadBtn.disabled = !result;
  el.convertBtn.hidden = state.busy;
  el.cancelBtn.hidden = !state.busy;
  el.convertBtn.disabled = !state.file || state.busy;
  el.clearAll.disabled = !state.file && !state.busy;

  // Download is the primary action once a result exists; the retry button
  // drops back to a secondary style in the same stack.
  el.convertBtn.classList.toggle('button--primary', !result);
  el.convertBtn.classList.toggle('button--ghost', result);

  if (startWasFocused && state.busy) {
    el.cancelBtn.focus();
  } else if (cancelWasFocused && !state.busy) {
    // Only move focus when cancel owned it at the swap. A background finish
    // must not steal focus from wherever the user is working.
    if (result) el.downloadBtn.focus();
    else el.convertBtn.focus();
  }

  if (state.busy) return;
  const isMp3 = state.format === 'mp3';
  el.convertLabel.textContent = state.result
    ? isMp3
      ? t('Извлечь снова', 'Extract again')
      : t('Конвертировать снова', 'Convert again')
    : state.failed
      ? t('Повторить', 'Try again')
      : isMp3
        ? t('Извлечь звук', 'Extract audio')
        : t('Конвертировать в MP4', 'Convert to MP4');
  el.convertBtn.dataset.tip = el.convertLabel.textContent;
  setIcon(el.convertBtn, state.failed ? 'icon-rotate' : 'icon-play');
}

function setProgress(value, text) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    updateJob(state.jobId, value / 100);
  }
  el.progressBox.hidden = false;
  const indeterminate = value === null || value === undefined;
  el.progressTrack.classList.toggle('is-indeterminate', indeterminate);
  const percent = indeterminate
    ? 0
    : Math.max(0, Math.min(100, Math.round(value)));
  el.progressBar.style.width = indeterminate ? '100%' : `${percent}%`;
  el.progressPercent.textContent = indeterminate ? '' : `${percent}%`;
  el.progressText.textContent = text || '';
  if (indeterminate) el.progressTrack.removeAttribute('aria-valuenow');
  else el.progressTrack.setAttribute('aria-valuenow', String(percent));
  el.progressTrack.setAttribute('aria-valuetext', text || '');
}

function hideProgress() {
  el.progressBox.hidden = true;
  el.progressTrack.classList.remove('is-indeterminate');
  el.progressBar.style.width = '0%';
  el.progressPercent.textContent = '';
  el.progressText.textContent = '';
  el.progressTrack.setAttribute('aria-valuenow', '0');
}

function errorMessage(code) {
  if (code === 'engine') {
    return t(
      'Не удалось загрузить компоненты конвертации. Проверьте интернет-соединение и повторите попытку.',
      'The local engine (JS, worker or WASM) could not be loaded. Check that the site files are reachable and reload the page. The file was never uploaded.',
    );
  }
  if (code === 'no-audio') {
    return t(
      'В файле нет звуковой дорожки, поэтому MP3 не получится. Выберите видео со звуком или формат MP4.',
      'The file has no audio track, so an MP3 cannot be made. Choose a video with sound or the MP4 format.',
    );
  }
  if (code === 'no-video') {
    return t(
      'В файле не найден видеопоток. Выберите видеофайл с изображением.',
      'No video stream was found in the file. Choose a video file with picture.',
    );
  }
  if (code === 'memory') {
    return t(
      'Браузеру не хватило памяти. Закройте лишние вкладки и попробуйте файл меньшего размера.',
      'The browser ran out of memory. Close other tabs and try a smaller file.',
    );
  }
  if (code === 'decode') {
    return t(
      'Файл повреждён или его кодек не поддерживается. Попробуйте другой MOV, WebM, MKV, AVI или MP4.',
      'The file is damaged or its codec is not supported. Try another MOV, WebM, MKV, AVI or MP4.',
    );
  }
  if (code === 'empty-output') {
    return state.format === 'mp3'
      ? t(
          'Извлечение не дало файла. Попробуйте другое видео со звуком.',
          'Extraction produced no file. Try another video with audio.',
        )
      : t(
          'Конвертация не дала файла. Попробуйте другой видеофайл.',
          'Conversion produced no file. Try another video file.',
        );
  }
  return state.format === 'mp3'
    ? t(
        'Не удалось извлечь звук. Возможно, его кодек не поддерживается. Попробуйте другой файл.',
        'The audio could not be extracted. Its codec may be unsupported. Try another file.',
      )
    : t(
        'Не удалось преобразовать файл. Возможно, кодек внутри файла не поддерживается. Попробуйте другой файл.',
        'The file could not be converted. Its codec may be unsupported. Try another file.',
      );
}

function renderErrors() {
  el.fileErrors.replaceChildren();
  if (!state.errors?.length) {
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

function clearFileErrors() {
  state.errors = [];
  renderErrors();
}

function setSelectedFileStatus() {
  setFileStatus(
    state.format === 'mp3'
      ? t(
          'Файл выбран. Проверьте его и нажмите «Извлечь MP3».',
          'File selected. Check it and press “Extract MP3”.',
        )
      : t(
          'Файл выбран. Проверьте его и нажмите «Конвертировать в MP4».',
          'File selected. Check it and press “Convert to MP4”.',
        ),
    'is-success',
  );
}

function setFileStatus(message, kind = '') {
  el.fileStatus.textContent = message;
  el.fileStatus.classList.toggle('is-success', kind === 'is-success');
}

function setProcessStatus(message, kind = '') {
  el.processStatus.textContent = message;
  el.processStatus.classList.toggle('is-success', kind === 'is-success');
}

function showProcessError(message) {
  el.processError.textContent = message;
  el.processError.hidden = false;
}

function clearProcessError() {
  el.processError.textContent = '';
  el.processError.hidden = true;
}

}
