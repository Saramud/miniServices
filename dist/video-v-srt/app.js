import { mountSubtitleAI } from '../shared/ai-ui.js';
import { parseSubtitles, serializeSubtitles } from '../shared/subtitles.js';
import { initLanguage } from '../shared/lang.js';
import { registerDestination, bindOutputAction } from '../shared/handoff.js';
import { registerResultAction } from '../shared/files-action.js';
import { acquireHeavyTask } from '../shared/heavy-task.js';
import { loadFFmpeg } from '../shared/ffmpeg-engine.js';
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
import { formatFileSize, triggerDownload } from '../shared/image-tools.js';
import { buildZip } from '../shared/zip.js';
import { mountVideoInput } from '../shared/ffmpeg-input.js';
import {
  MAX_DURATION_SECONDS,
  MAX_INPUT_BYTES,
  STAGE_KEYS,
  buildExtractArgs,
  buildSpeechChunks,
  cleanSpeechResult,
  classifyExtractionFailure,
  detectSpeechWindows,
  exceedsDurationLimit,
  fileExtension,
  formatDuration,
  formatSrt,
  formatSrtTime,
  languageName,
  mergeCues,
  normalizeAudioLevel,
  outputFileName,
  parseFfmpegDuration,
  parseMono16kWav,
  readCueEdit,
  audioDurationSeconds,
  validateAudioDuration,
  validateVideoFile,
  transcriptQualityWarnings,
} from './stt.js';
import { canDecodeAudioNatively, decodeAudioNatively } from './audio.js';
import { isActiveView } from '../shared/nav-guard.js';
import { bindFilePicker, setToolState } from '../shared/tool-ui.js';
import {
  deviceLimitBytes,
  deviceLimitReason,
  deviceTranscriptionDurationSeconds,
} from '../shared/device-size.js';

if (isActiveView(import.meta.url)) {

const jobRoute = location.pathname + location.search;
const IS_EN = String(document.documentElement.lang || 'ru')
  .toLowerCase()
  .startsWith('en');
const t = (ru, en) => (IS_EN ? en : ru);
const $ = (id) => document.getElementById(id);

// The converter already vendors a pinned, single-threaded FFmpeg.wasm. This
// tool imports that same runtime from the same origin instead of copying it.

const WORKER_URL = new URL('./worker.js', import.meta.url);
const MAX_QUEUE_FILES = 10;
const NATIVE_MAX_SECONDS = 60;
const NATIVE_MAX_BYTES = 50 * 1024 * 1024;
const INPUT_LIMIT_BYTES = deviceLimitBytes('transcription', {
  fallbackBytes: MAX_INPUT_BYTES,
});
const INPUT_LIMIT_MIB = Math.round(INPUT_LIMIT_BYTES / 1024 ** 2);
const DURATION_LIMIT_SECONDS = deviceTranscriptionDurationSeconds({
  fallbackSeconds: MAX_DURATION_SECONDS,
});
const DURATION_LIMIT_MINUTES = Math.round(DURATION_LIMIT_SECONDS / 60);
const encoder = new TextEncoder();

const STAGE_LABELS = {
  check: [t('Проверяем видео', 'Checking the video'), t('Размер и длительность', 'Size and duration')],
  audio: [t('Готовим звук', 'Preparing audio'), ''],
  model: [t('Загружаем компоненты', 'Downloading components'), t('При первом запуске', 'On the first run')],
  speech: [t('Распознаём речь', 'Recognizing speech'), ''],
  srt: [t('Собираем субтитры', 'Preparing subtitles'), ''],
};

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
  languageFieldset: $('languageFieldset'),
  startBtn: $('startBtn'),
  startLabel: $('startLabel'),
  cancelBtn: $('cancelBtn'),
  progressBox: $('progressBox'),
  progressTrack: $('progressTrack'),
  progressBar: $('progressBar'),
  progressText: $('progressText'),
  progressPercent: $('progressPercent'),
  stageList: $('stageList'),
  processStatus: $('processStatus'),
  processError: $('processError'),
  previewEmpty: $('previewEmpty'),
  cueList: $('cueList'),
  resultBadge: $('resultBadge'),
  outCues: $('outCues'),
  outDuration: $('outDuration'),
  outLanguage: $('outLanguage'),
  outSize: $('outSize'),
  resultFile: $('resultFile'),
  resultName: $('resultName'),
  resultMeta: $('resultMeta'),
  downloadBtn: $('downloadBtn'),
  queue: $('fileQueue'),
  queueCount: $('queueCount'),
  zipBtn: $('zipBtn'),
  cueError: $('cueError'),
};

const state = {
  file: null,
  queue: [],
  current: null,
  queueRun: null,
  fileToken: 0,
  meta: null,
  language: IS_EN ? 'en' : 'ru',
  busy: false,
  failed: false,
  token: 0,
  ffmpeg: null,
  worker: null,
  pendingWorker: null,
  result: null,
  logTail: [],
  errors: [],
  stageStates: {},
  stageDetails: {},
  progressToken: null,
  lastProgress: 0,
  inputDuration: null,
  jobId: '',
};

let unloading = false;

const showSelected = bindFilePicker(el.fileInput, el.dropzone, addFiles, {
  deviceSize: { kind: 'transcription', maxBytes: MAX_INPUT_BYTES },
  blocked: () => Boolean(state.queueRun),
  limits: t(
    `MP4, MOV, WebM, MKV, AVI, MP3, WAV или M4A. До ${MAX_QUEUE_FILES} файлов, каждый до ${INPUT_LIMIT_MIB} МиБ и ${DURATION_LIMIT_MINUTES} минут.`,
    `MP4, MOV, WebM, MKV, AVI, MP3, WAV or M4A. Up to ${MAX_QUEUE_FILES} files, each up to ${INPUT_LIMIT_MIB} MiB and ${DURATION_LIMIT_MINUTES} minutes.`,
  ),
});
const exportFormat = document.createElement('select'); exportFormat.id = 'exportFormat';
for (const value of ['srt', 'vtt', 'txt']) { const option = document.createElement('option'); option.value = value; option.textContent = value.toUpperCase(); exportFormat.append(option); }
exportFormat.value = document.body.dataset.speechDefault === 'txt' ? 'txt' : 'srt';
const exportLabel = document.createElement('label'); exportLabel.className = 'speech-export-format'; exportLabel.textContent = t('Формат скачивания', 'Download format'); exportLabel.append(exportFormat); el.downloadBtn.before(exportLabel);
exportFormat.onchange = () => { el.downloadBtn.querySelector('span').textContent = t(`Скачать ${exportFormat.value.toUpperCase()}`, `Download ${exportFormat.value.toUpperCase()}`); };
exportFormat.onchange();
const translationLink = document.createElement('a'); translationLink.className = 'button button--ghost'; translationLink.textContent = t('Перевести субтитры', 'Translate subtitles'); translationLink.href = new URL(IS_EN ? '../en/translate-subtitles/' : '../perevesti-subtitry/', import.meta.url).href;
el.downloadBtn.after(translationLink);
bindOutputAction(translationLink, () => state.result?.bytes ? [{ blob: new Blob([state.result.bytes], { type: 'application/x-subrip' }), filename: state.result.name, kind: 'text', mime: 'application/x-subrip' }] : [], showProcessError);
const transcriptWrap = document.createElement('label'); transcriptWrap.textContent = t('Текст без подтверждённых таймкодов — можно исправить', 'Text without confirmed timestamps — editable'); transcriptWrap.hidden = true;
const transcriptEditor = document.createElement('textarea'); transcriptEditor.id = 'untimedTranscript'; transcriptEditor.className = 'ai-text ai-editor'; transcriptEditor.rows = 12; transcriptWrap.append(transcriptEditor); el.cueList.after(transcriptWrap);
transcriptEditor.oninput = () => { if (!state.result?.timingIncomplete) return; state.result.transcript = transcriptEditor.value; state.result.qualityWarnings = transcriptQualityWarnings(transcriptEditor.value); renderResultInfo(); updateButtons(); };
const qualityNote = document.createElement('p'); qualityNote.id = 'transcriptQualityWarning'; qualityNote.className = 'error-text'; qualityNote.setAttribute('role','status'); qualityNote.hidden = true;
el.cueList.before(qualityNote);

const subtitleAI = mountSubtitleAI(el.resultName.closest('.panel'), { en: IS_EN, getData: () =>
  state.result?.timingIncomplete ? { name: state.result.name, text: state.result.transcript } : state.result?.bytes ? { name: state.result.name, parsed: parseSubtitles(new TextDecoder().decode(state.result.bytes), { format: 'srt' }) } : null });
init();

function init() {
  registerDestination(el.dropzone.closest('body'), { hasInputs: () => state.queue.length > 0, busy: () => Boolean(state.busy || state.queueRun), report: showProcessError,
    acceptInputs: (files, { mode }) => { if (mode === 'replace') clearAll(); return addFiles(files); } });
  registerResultAction(currentOutput, {
    names() {
      const names = currentOutput().map(item => item.filename);
      if (!el.zipBtn.hidden && !state.queueRun) names.push(state.zipName || 'subtitles.zip');
      return names;
    },
    rename(names) {
      if (!el.zipBtn.hidden) state.zipName = names.pop();
      if (names.length) {
        const base = names[0].slice(0, names[0].lastIndexOf('.'));
        state.result.name = base + (state.result.timingIncomplete ? '.txt' : '.srt');
        renderResultInfo();
      }
    },
  });
  initLanguage();
  const pageBody = el.dropzone.closest('body');
  const limitFacts = pageBody.querySelector('[data-limit-facts]');
  if (limitFacts) {
    limitFacts.textContent = t(
      `${INPUT_LIMIT_MIB} МиБ · ${DURATION_LIMIT_MINUTES} минут`,
      `${INPUT_LIMIT_MIB} MiB · ${DURATION_LIMIT_MINUTES} minutes`,
    );
  }
  const durationHint = pageBody.querySelector('[data-duration-hint]');
  if (durationHint) {
    durationHint.textContent = t(
      `до ${DURATION_LIMIT_MINUTES} минут`,
      `up to ${DURATION_LIMIT_MINUTES} minutes`,
    );
  }
  resetStages();
  setLanguage(state.language);


  for (const radio of document.querySelectorAll('input[name="speechLanguage"]')) {
    radio.addEventListener('change', () => {
      if (radio.checked) {
        setLanguage(radio.value);
        renderQueue();
        renderResultInfo();
      }
    });
  }

  el.clearAll.addEventListener('click', () => {
    clearAll();
    el.fileInput.focus();
  });
  el.startBtn.addEventListener('click', runQueue);
  el.cancelBtn.addEventListener('click', () => {
    stopQueue();
    if (!cancelActive()) render();
  });
  el.downloadBtn.addEventListener('click', downloadResult);
  el.zipBtn.addEventListener('click', downloadZip);

  window.addEventListener('pagehide', () => {
    unloading = true;
    if (state.busy) interruptJob(state.jobId);
    stopQueue();
    cancelActive({ silent: true, keepJob: true });
    releaseWorker();
    releaseFfmpeg();
  });

  render();
  restoreInterruptedJob();
}

async function restoreInterruptedJob() {
  const job = getJob();
  if (!job || job.tool !== 'video-srt' || job.status === 'running') return;
  if (state.file) return;
  const saved = await loadInput('video-srt');
  if (!saved?.blob || state.queue.length) return;
  const file =
    saved.blob instanceof File
      ? saved.blob
      : new File([saved.blob], saved.name || 'video', {
          type: saved.type || 'video/mp4',
        });
  addFiles([file]);
  setProcessStatus(
    t(
      'Файл восстановлен. Нажмите «Распознать речь» ещё раз.',
      'The file was restored. Press Recognize again.',
    ),
    'is-success',
  );
}

function setLanguage(value) {
  state.language = value === 'en' ? 'en' : 'ru';
  const radio = document.querySelector(
    `input[name="speechLanguage"][value="${state.language}"]`,
  );
  if (radio) radio.checked = true;
}

function addFiles(files) {
  if (state.queueRun || !files.length) return;
  const errors = [];
  let skipped = 0;
  for (const file of files) {
    const error = validateVideoFile(file, { maxBytes: INPUT_LIMIT_BYTES });
    if (error) {
      errors.push(`${file.name} — ${fileErrorMessage(error, file)}`);
    } else if (state.queue.length < MAX_QUEUE_FILES) {
      state.queue.push({ file, status: 'pending', meta: null, result: null, error: '' });
    } else {
      skipped += 1;
    }
  }
  if (skipped) {
    errors.push(t('В очереди помещается до 10 видео.', 'The queue holds up to 10 videos.'));
  }
  if (!state.current && state.queue.length) selectEntry(state.queue[0]);
  state.errors = errors;
  renderErrors();
  renderQueue();
  updateButtons();
}

function selectEntry(entry) {
  const file = entry.file;
  state.fileToken += 1;
  const token = state.fileToken;

  state.current = entry;
  state.file = file;
  state.meta = entry.meta;
  state.failed = entry.status === 'failed';
  state.result = entry.result;
  state.logTail = [];
  state.errors = [];
  clearProcessError();
  setProcessStatus('');
  hideProgress();
  resetStages();
  if (entry.result) {
    setFileStatus(entry.result.timingIncomplete ? t('Текст готов. Подтверждённых таймкодов не хватает; доступен TXT.', 'Text is ready. Some confirmed timestamps are missing; TXT is available.') : t('Субтитры готовы к правке и скачиванию.', 'Subtitles are ready to edit and download.'), 'is-success');
  } else {
    setSelectedFileStatus();
  }
  if (entry.error) showProcessError(entry.error);
  render();
  renderErrors();

  if (entry.meta) return;
  readVideoMetadata(file).then((meta) => {
    entry.meta = meta;
    if (token !== state.fileToken || state.file !== file) return;
    state.meta = meta;
    if (isKnownTooLong() && !state.busy) {
      showProcessError(fileErrorMessage('too-long', file));
      updateButtons();
    }
    renderFileCard();
  });
}

async function runQueue() {
  if (state.queueRun || !state.current) return;
  const pending = state.queue.filter((entry) => entry.status === 'pending');
  const entries = pending.length ? pending : [state.current];
  state.queueRun = entries;
  for (const entry of entries) {
    if (state.queueRun !== entries) return;
    if (state.current !== entry) selectEntry(entry);
    entry.status = 'running';
    entry.progress = null;
    entry.error = '';
    await start();
    if (state.queueRun !== entries) return;
    entry.status = state.result ? 'done' : 'failed';
    entry.result = state.result;
    entry.error = state.failed ? el.processError.textContent : '';
  }
  state.queueRun = null;
  if (entries.length > 1) {
    const completed = entries.filter((entry) => entry.status === 'done');
    if (!state.result && completed.length) selectEntry(completed.at(-1));
    setProcessStatus(t(
      `Готово ${completed.length} из ${entries.length} видео.`,
      `${completed.length} of ${entries.length} videos ready.`,
    ), completed.length ? 'is-success' : '');
  }
  render();
}

function stopQueue() {
  state.queueRun = null;
  if (state.current?.status === 'running') {
    state.current.status = state.current.result ? 'done' : 'pending';
  }
}

function isKnownTooLong() {
  return exceedsDurationLimit(state.meta?.duration, DURATION_LIMIT_SECONDS);
}

/**
 * A best-effort hint for the selected-file card. Containers Chrome cannot
 * preview (often MKV or AVI) still go through FFmpeg and the exact duration
 * check after extraction.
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
      const duration = Number(video.duration);
      finish({
        duration: Number.isFinite(duration) && duration > 0 ? duration : null,
        width: Number(video.videoWidth) || null,
        height: Number(video.videoHeight) || null,
      });
    };
    video.onerror = () => finish(null);
    video.src = url;
  });
}

async function start() {
  if (!state.file || state.busy) return;
  let releaseHeavy;
  try { releaseHeavy = acquireHeavyTask('video-srt'); }
  catch { showProcessError(t('Во вкладке уже идёт тяжёлая обработка. Дождитесь её окончания или отмените её.', 'Another heavy task is running in this tab. Wait for it to finish or cancel it.')); return; }
  if (isKnownTooLong()) {
    releaseHeavy();
    state.failed = true;
    state.result = null;
    showProcessError(fileErrorMessage('too-long', state.file));
    return;
  }

  const token = state.token + 1;
  state.token = token;
  state.busy = true;
  state.failed = false;
  state.result = null;
  state.logTail = [];
  state.inputDuration = null;
  state.stageStates = {};
  state.stageDetails = {};
  state.progressToken = null;
  state.lastProgress = 0;
  state.jobId = startJob({
    tool: 'video-srt',
    route: jobRoute,
  });
  saveInput(state.file, 'video-srt');
  clearProcessError();
  clearFileErrors();
  hideProgress();
  resetStages();
  setProcessStatus('');
  setFileStatus(
    t(
      'Идёт распознавание речи. Дождитесь SRT или отмените запуск.',
      'Speech recognition is running. Wait for the SRT or cancel the run.',
    ),
  );
  setStage('check', 'active');
  render();
  updateButtons();

  const file = state.file;
  const inputName = `input-${token}.${fileExtension(file.name) || 'video'}`;
  const outputName = `audio-${token}.wav`;
  let worker = null;

  try {
    setStageDetail('check', t('Проверяем расширение и вес', 'Checking extension and size'));
    if (file.size > INPUT_LIMIT_BYTES) throw makeError('size');
    setStage('check', 'done');

    setStage('audio', 'active');
    setStageDetail('audio', t('Готовим звук…', 'Preparing audio…'));
    setProgress(null, t('Готовим извлечение звука…', 'Preparing audio extraction…'));

    const decoded = await prepareAudio(file, token, inputName, outputName);
    if (token !== state.token) return;
    state.progressToken = null;
    const duration = decoded.duration;
    const samples = normalizeAudioLevel(decoded.samples);

    setStage('audio', 'done');
    setStageDetail('audio', formatDuration(duration));

    // Pauses are found without a model; each window is transcribed on its own,
    // so silence between phrases never reaches Whisper.
    const windows = detectSpeechWindows(samples);
    if (!windows.length) throw makeError('no-speech');
    const chunks = buildSpeechChunks(samples, windows);
    if (!chunks.length) throw makeError('no-speech');

    setStage('model', 'active');
    setStageDetail(
      'model',
      t('При первом запуске это может занять больше времени.', 'This can take longer on the first run.'),
    );
    setProgress(null, t('Подготавливаем распознавание…', 'Preparing speech recognition…'));
    updateJob(state.jobId, null);

    worker = ensureWorker();
    const speech = await transcribeChunks(
      worker,
      samples,
      chunks,
      duration,
      token,
    );
    if (token !== state.token) return;

    setStage('model', 'done');
    setStageDetail(
      'model',
      t('Модель готова', 'Model ready'),
    );
    setStage('speech', 'done');
    setStageDetail(
      'speech',
      t(
        `${speech.cues.length} реплик(и) с метками времени`,
        `${speech.cues.length} cue(s) with timestamps`,
      ),
    );

    setStage('srt', 'active');
    setProgress(null, t('Готовим субтитры…', 'Preparing subtitles…'));
    const srt = speech.timingIncomplete ? '' : formatSrt(speech.cues);
    if (!srt && !speech.text) throw makeError('no-speech');
    const name = outputFileName(file.name, state.language).replace(/\.srt$/i, speech.timingIncomplete ? '-untimed.txt' : '.srt');
    if (token !== state.token) return;

    state.result = {
      bytes: srt ? encoder.encode(srt) : null,
      timingIncomplete: speech.timingIncomplete,
      transcript: speech.timingIncomplete ? speech.text : '',
      qualityWarnings: speech.qualityWarnings,
      name,
      cues: speech.cues,
      duration: speech.duration,
      language: state.language,
      edits: speech.cues.map((cue) => ({
        start: formatSrtTime(cue.start),
        end: formatSrtTime(cue.end),
        text: cue.text,
      })),
    };
    if (speech.timingIncomplete) { exportFormat.value = 'txt'; exportFormat.onchange(); }
    state.failed = false;
    setStage('srt', 'done');
    setStageDetail('srt', speech.timingIncomplete ? t('Готов TXT; SRT/VTT недоступны без подтверждённых таймкодов', 'TXT is ready; SRT/VTT need confirmed timestamps') : t('SRT готов', 'SRT is ready'));
    setProgress(100, t('Готово: 100%', 'Done: 100%'));
    finishJob(state.jobId);
    clearInput();
    setFileStatus(
      speech.timingIncomplete ? t('Текст распознан. Не хватает таймкодов: исправьте текст и скачайте TXT.', 'Text recognized. Some timestamps are missing: edit the text and download TXT.') : t(
        'Речь распознана. SRT готов к скачиванию.',
        'Speech recognized. The SRT is ready to download.',
      ),
      'is-success',
    );
    setProcessStatus(
      speech.timingIncomplete ? t('Часть меток времени не получена. Проверьте текст и возможные повторы на границах частей.', 'Some timestamps are missing. Check the wording and possible repetitions at chunk boundaries.') : t(
        'Распознавание завершено. Проверьте метки времени и скачайте SRT.',
        'Recognition finished. Check the timestamps and download the SRT.',
      ),
      'is-success',
    );
    render();
  } catch (error) {
    if (token !== state.token) return;
    const code = error?.code || 'speech';
    if (code === 'audio' || code === 'unknown') {
      const classified = classifyExtractionFailure(state.logTail);
      if (classified !== 'audio') {
        failWith(code === 'audio' ? classified : code, error);
        cleanupAfterFailure();
        return;
      }
    }
    failWith(code, error);
    cleanupAfterFailure();
  } finally {
    releaseHeavy();
    if (token === state.token) {
      state.busy = false;
      state.progressToken = null;
      render();
      updateButtons();
    }
  }
}

function failWith(code, error) {
  state.failed = true;
  state.result = null;
  hideProgress();
  setFileStatus(
    t(
      'Распознавание не завершено. Можно повторить запуск.',
      'Recognition did not finish. You can try again.',
    ),
  );
  const current = STAGE_KEYS.find((key) => state.stageStates[key] === 'active');
  if (current) setStage(current, 'error');
  setProcessStatus('');
  showProcessError(errorMessage(code, error));
  if (!unloading) failJob(state.jobId);
  if (code === 'engine' || code === 'memory') {
    releaseFfmpeg();
  }
}

function cleanupAfterFailure() {
  // A failed worker may be wedged. Drop it; retry creates a fresh one.
  releaseWorker();
  render();
}

/**
 * Produces mono 16 kHz samples. A browser that can decode the container does
 * it natively; FFmpeg.wasm is loaded lazily only for MKV, AVI, unknown
 * durations and codecs the browser rejects. The video is never uploaded.
 */
async function prepareAudio(file, token, inputName, outputName) {
  const extension = fileExtension(file.name);
  const knownDuration = Number(state.meta?.duration);
  const nativeCandidate =
    canDecodeAudioNatively() &&
    ['mp4', 'mov', 'webm'].includes(extension) &&
    Number.isFinite(knownDuration) &&
    knownDuration > 0 &&
    knownDuration <= NATIVE_MAX_SECONDS &&
    file.size <= NATIVE_MAX_BYTES;

  if (nativeCandidate) {
    setStageDetail(
      'audio',
      t('Декодируем звук в браузере…', 'Decoding audio in the browser…'),
    );
    try {
      const native = await decodeAudioNatively(file, {
        maxDurationSeconds: NATIVE_MAX_SECONDS,
      });
      if (token !== state.token) throw makeError('cancelled');
      return {
        samples: native.samples,
        duration: native.duration,
        source: 'native',
      };
    } catch {
      if (token !== state.token) throw makeError('cancelled');
      // Any other native failure falls back to FFmpeg below.
    }
  }

  setStageDetail('audio', t('Подготавливаем чтение звука…', 'Preparing to read audio…'));
  let ffmpeg = state.ffmpeg;
  if (!ffmpeg?.loaded) {
    try {
      ffmpeg = await loadFFmpeg({ onLog: onFfmpegLog, onProgress: onFfmpegProgress,
        onInstance: (instance) => { if (token !== state.token) { instance.terminate(); throw makeError('cancelled'); } state.ffmpeg = instance; } });
    } catch (error) { throw makeError(token !== state.token ? 'cancelled' : 'engine', error); }
  }
  if (token !== state.token) throw makeError('cancelled');

  let input = null;
  try {
    setStageDetail('audio', t('Открываем видеофайл…', 'Opening the video file…'));
    input = await mountVideoInput(ffmpeg, file, inputName, `/video-${token}`).catch((error) => {
      throw makeError('engine', error);
    });
    if (token !== state.token) throw makeError('cancelled');

    state.progressToken = token;
    setProgress(null, t('Извлекаем звук…', 'Extracting audio…'));
    const exitCode = await ffmpeg.exec(
      buildExtractArgs(input.path, outputName, DURATION_LIMIT_SECONDS + 1),
    );
    if (token !== state.token) throw makeError('cancelled');
    if (exitCode !== 0) throw makeError(classifyExtractionFailure(state.logTail));

    // The container may be longer than its audio track.
    if (exceedsDurationLimit(state.inputDuration, DURATION_LIMIT_SECONDS)) throw makeError('too-long');

    const wav = await ffmpeg.readFile(outputName);
    if (token !== state.token) throw makeError('cancelled');
    const samples = parseMono16kWav(wav);
    const duration = audioDurationSeconds(samples.length);
    const durationError = validateAudioDuration(duration, DURATION_LIMIT_SECONDS);
    if (durationError) throw makeError(durationError);
    return { samples, duration, source: 'ffmpeg' };
  } finally {
    if (state.ffmpeg === ffmpeg && ffmpeg.loaded) {
      await safeDelete(ffmpeg, outputName);
      await input?.close();
    }
  }
}

/**
 * Creates (or keeps) one dedicated worker. On success it stays alive so a
 * second run reuses the loaded model; cancellation and clear terminate it.
 */
function ensureWorker() {
  if (!state.worker) {
    state.worker = new Worker(WORKER_URL, { type: 'module' });
  }
  return state.worker;
}

const WORKER_IDLE_TIMEOUT_MS = 60000;

function transcribeChunks(worker, samples, chunks, totalDuration, token) {
  const cues = [];
  const texts = []; let timingIncomplete = false;

  return chunks
    .reduce(
      (previous, chunk, index) =>
        previous.then(async () => {
          if (token !== state.token) throw makeError('cancelled');
          const slice = samples.slice(chunk.startSample, chunk.endSample);
          const result = await transcribeChunk(worker, slice, {
            offset: chunk.start,
            duration: chunk.end - chunk.start,
            token,
            index,
            total: chunks.length,
          });
          cues.push(...(Array.isArray(result.cues) ? result.cues : []));
          if (result.text?.trim()) texts.push(result.text.trim());
          timingIncomplete ||= Boolean(result.timingIncomplete);
        }),
      Promise.resolve(),
    )
    .then(() => {
      const speech = cleanSpeechResult({ cues, text: texts.join('\n\n') });
      const merged = mergeCues(speech.cues, totalDuration);
      if (!merged.length && !speech.text) throw makeError('no-speech');
      return { ...speech, cues: merged, duration: totalDuration, timingIncomplete: timingIncomplete || !merged.length };
    });
}

function transcribeChunk(
  worker,
  samples,
  { offset, duration, token, index, total },
) {
  return new Promise((resolve, reject) => {
    let watchdog = 0;
    let settled = false;

    const cleanup = () => {
      window.clearTimeout(watchdog);
      watchdog = 0;
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      if (state.pendingWorker?.token === token) state.pendingWorker = null;
    };
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback(value);
    };
    const armWatchdog = () => {
      window.clearTimeout(watchdog);
      watchdog = window.setTimeout(() => {
        finish(reject, makeError('timeout'));
        // A wedged ONNX call cannot be interrupted politely; dropping the
        // worker is the only way to stop it and free its memory.
        releaseWorker();
      }, WORKER_IDLE_TIMEOUT_MS);
    };

    const onMessage = (event) => {
      if (token !== state.token) return;
      const message = event.data;
      if (!message) return;
      armWatchdog();

      if (message.type === 'status') {
        if (message.stage === 'model') {
          setStage('model', 'active');
          setProgress(null, t('Подготавливаем распознавание…', 'Preparing speech recognition…'));
        } else if (message.stage === 'speech') {
          el.firstRunHint.hidden = true;
          setStage('model', 'done');
          setStage('speech', 'active');
          const elapsed = Math.max(0, Math.floor(Number(message.elapsed) || 0));
          const label =
            total > 1
              ? t(
                  `Распознанных частей: ${index} из ${total} · ${elapsed} с`,
                  `Parts recognized: ${index} of ${total} · ${elapsed} s`,
                )
              : t(
                  `Распознаём речь… ${elapsed} с`,
                  `Recognizing speech… ${elapsed} s`,
                );
          setStageDetail('speech', label);
          const percent =
            total > 1 ? Math.round((index / total) * 100) : null;
          setProgress(percent, label);
        }
        return;
      }

      if (message.type === 'done') {
        setStage('model', 'done');
        setStage('speech', 'done');
        finish(resolve, message);
        return;
      }

      if (message.type === 'error') {
        finish(reject, makeError(message.code || 'speech', message.message));
      }
    };
    const onError = (event) => {
      finish(
        reject,
        makeError('model', event?.message || 'worker failed'),
      );
    };

    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    state.pendingWorker = { token, reject: (error) => finish(reject, error) };
    armWatchdog();

    // `samples` is an independent slice, so transferring it never detaches
    // the full recording still used by the remaining windows.
    worker.postMessage(
      {
        type: 'transcribe',
        audio: samples,
        duration,
        offset,
        language: state.language,
      },
      [samples.buffer],
    );
  });
}

function onFfmpegLog(data) {
  const message =
    typeof data === 'string' ? data : String(data?.message || data || '');
  if (!message) return;
  state.logTail.push(message);
  if (state.logTail.length > 60) state.logTail.shift();
  if (state.inputDuration === null) {
    const parsed = parseFfmpegDuration([message]);
    if (parsed !== null) state.inputDuration = parsed;
  }
}

function onFfmpegProgress(data) {
  if (!state.busy || state.progressToken === null || !(state.inputDuration > 0)) return;
  const value = Number(data?.progress);
  if (!Number.isFinite(value) || value > 1 || value < state.lastProgress) return;
  state.lastProgress = value;
  const percent = Math.round(state.lastProgress * 100);
  setStageDetail('audio', t(`Извлечение звука · ${percent}%`, `Audio extraction · ${percent}%`));
  setProgress(
    percent,
    t(`Извлекаем звук… ${percent}%`, `Extracting audio… ${percent}%`),
  );
}

async function safeDelete(ffmpeg, name) {
  try {
    await ffmpeg.deleteFile(name);
  } catch {
    /* The file may not exist after a failed command. */
  }
}

function cancelActive({ silent = false, keepJob = false } = {}) {
  if (!state.busy) return false;
  state.token += 1;
  state.busy = false;
  state.progressToken = null;
  const pending = state.pendingWorker;
  state.pendingWorker = null;
  if (pending) {
    try {
      pending.reject(makeError('cancelled'));
    } catch {
      /* The promise is already settled. */
    }
  }
  releaseFfmpeg();
  releaseWorker();
  hideProgress();
  state.result = state.current?.result || null;
  if (!silent) {
    resetStages();
    setSelectedFileStatus();
    setProcessStatus(
      t(
        'Распознавание отменено. Файл и язык остались выбранными.',
        'Recognition cancelled. The file and language are still selected.',
      ),
    );
  }
  render();
  updateButtons();
  if (!keepJob) {
    clearJob(state.jobId);
    clearInput();
  }
  return true;
}

function releaseFfmpeg() {
  const ffmpeg = state.ffmpeg;
  state.ffmpeg = null;
  if (!ffmpeg) return;
  try {
    ffmpeg.terminate();
  } catch {
    /* Already terminated. */
  }
}

function releaseWorker() {
  const worker = state.worker;
  state.worker = null;
  if (!worker) return;
  try {
    worker.terminate();
  } catch {
    /* Already terminated. */
  }
}


function currentOutput() {
  const result = state.result;
  if ((!result?.bytes && !result?.transcript?.trim()) || state.queueRun) return [];
  const format = exportFormat.value;
  if (result.timingIncomplete) {
    if (format !== 'txt') return [];
    const blob = new Blob([result.transcript], { type: 'text/plain;charset=utf-8' });
    return [{ blob, filename: result.name, kind: 'text', mime: blob.type }];
  }
  const parsed = parseSubtitles(new TextDecoder().decode(result.bytes), { format: 'srt' });
  const text = format === 'txt' ? parsed.cues.map((cue) => cue.text).join('\n\n') : serializeSubtitles(parsed, format);
  const type = format === 'srt' ? 'application/x-subrip;charset=utf-8' : format === 'vtt' ? 'text/vtt;charset=utf-8' : 'text/plain;charset=utf-8';
  const blob = new Blob([text], { type });
  return [{ blob, filename: result.name.replace(/\.srt$/i, `.${format}`), kind: 'text', mime: type }];
}

function downloadResult() {
  const result = state.result;
  if ((!result?.bytes && !result?.transcript?.trim()) || state.queueRun) return;
  const format = exportFormat.value;
  if (result.timingIncomplete) {
    if (format === 'txt') triggerDownload(new Blob([result.transcript], { type: 'text/plain;charset=utf-8' }), result.name);
    return;
  }
  const parsed = parseSubtitles(new TextDecoder().decode(result.bytes), { format: 'srt' });
  const text = format === 'txt' ? parsed.cues.map((cue) => cue.text).join('\n\n') : serializeSubtitles(parsed, format);
  const blob = new Blob([text], { type: format === 'srt' ? 'application/x-subrip;charset=utf-8' : format === 'vtt' ? 'text/vtt;charset=utf-8' : 'text/plain;charset=utf-8' });
  triggerDownload(blob, result.name.replace(/\.srt$/i, `.${format}`));
}

function downloadZip() {
  const results = state.queue.filter((entry) => entry.status === 'done' && entry.result?.bytes).map((entry) => entry.result);
  if (!results.length) return;
  triggerDownload(new Blob([buildZip(results)], { type: 'application/zip' }), state.zipName || 'subtitles.zip');
}

function clearAll() {
  state.zipName = '';
  stopQueue();
  cancelActive({ silent: true });
  releaseFfmpeg();
  releaseWorker();
  state.fileToken += 1;
  state.file = null;
  state.current = null;
  state.queue = [];
  state.meta = null;
  state.failed = false;
  state.result = null;
  state.errors = [];
  state.logTail = [];
  el.fileInput.value = '';
  hideProgress();
  resetStages();
  clearFileErrors();
  clearProcessError();
  setFileStatus('');
  setProcessStatus('');
  clearJob(state.jobId);
  clearInput();
  render();
  updateButtons();
}

function render() {
  renderFileCard();
  renderQueue();
  renderStages();
  renderPreview();
  updateButtons();
}

function renderQueue() {
  el.queue.hidden = state.queue.length < 2;
  el.queueCount.textContent = state.queue.length > 0
    ? t(`Видео в списке: ${state.queue.length} из ${MAX_QUEUE_FILES}`, `Videos in the list: ${state.queue.length} of ${MAX_QUEUE_FILES}`)
    : '';
  el.queue.replaceChildren();
  const statuses = {
    pending: t('В очереди', 'Queued'),
    running: t('Распознаём', 'Transcribing'),
    done: t('Готово', 'Ready'),
    failed: t('Ошибка', 'Failed'),
  };
  for (const entry of state.queue) {
    const row = document.createElement('li');
    const select = document.createElement('button');
    select.type = 'button';
    select.className = 'queue-file';
    select.disabled = Boolean(state.queueRun);
    select.setAttribute('aria-pressed', String(state.current === entry));
    const name = document.createElement('strong');
    name.textContent = entry.file.name;
    const status = document.createElement('span');
    status.dataset.state = entry.status;
    if (entry.status === 'running' && entry.progress !== null) {
      status.textContent = `${statuses.running} · ${entry.progress}%`;
    } else if (entry.status === 'done' && entry.result.language !== state.language) {
      status.textContent = t('Предыдущий', 'Previous');
    } else {
      status.textContent = statuses[entry.status];
    }
    select.append(name, status);
    select.addEventListener('click', () => {
      if (entry !== state.current) {
        selectEntry(entry);
        el.queue.children[state.queue.indexOf(entry)]?.firstElementChild?.focus();
      }
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'queue-remove';
    remove.disabled = Boolean(state.queueRun);
    remove.textContent = '×';
    remove.setAttribute('aria-label', t(`Убрать ${entry.file.name}`, `Remove ${entry.file.name}`));
    remove.addEventListener('click', () => {
      const index = state.queue.indexOf(entry);
      if (state.queue.length === 1) {
        clearAll();
        el.fileInput.focus();
        return;
      }
      state.queue.splice(index, 1);
      const neighbor = state.queue[Math.min(index, state.queue.length - 1)];
      if (entry === state.current) selectEntry(neighbor);
      else render();
      el.queue.children[state.queue.indexOf(neighbor)]?.firstElementChild?.focus();
    });
    const action = state.queueRun && entry.status === 'done' && entry.result?.bytes ? document.createElement('button') : remove;
    if (action !== remove) {
      action.type = 'button';
      action.className = 'queue-remove queue-download';
      action.textContent = 'SRT';
      action.setAttribute('aria-label', t(`Скачать SRT: ${entry.file.name}`, `Download SRT: ${entry.file.name}`));
      action.addEventListener('click', () => {
        const { bytes, name } = entry.result;
        triggerDownload(new Blob([bytes], { type: 'application/x-subrip;charset=utf-8' }), name);
      });
    }
    row.append(select, action);
    el.queue.append(row);
  }
}

function renderFileCard() {
  const file = state.file;
  showSelected(Boolean(file));
  el.selectedFile.hidden = !file;
  el.dropSub.textContent = file
    ? t(`В очереди ${state.queue.length} из ${MAX_QUEUE_FILES}`, `${state.queue.length} of ${MAX_QUEUE_FILES} in queue`)
    : t('или перетащите файлы сюда', 'or drop files here');

  if (!file) return;

  el.selectedName.textContent = file.name || t('видео', 'video');
  el.selectedName.title = file.name || t('видео', 'video');
  const parts = [
    (fileExtension(file.name) || 'video').toUpperCase(),
    formatFileSize(file.size, IS_EN ? 'en' : 'ru'),
  ];
  if (state.meta?.duration) {
    parts.push(formatDuration(state.meta.duration));
  } else {
    parts.push(t('длительность проверим при запуске', 'duration checked when processing starts'));
  }
  if (isKnownTooLong()) {
    parts.push(t(`длиннее ${DURATION_LIMIT_MINUTES} минут`, `longer than ${DURATION_LIMIT_MINUTES} minutes`));
  }
  el.selectedMeta.textContent = parts.join(' · ');
}

function renderStages() {
  el.stageList.replaceChildren();
  STAGE_KEYS.forEach((key, index) => {
    const status = state.stageStates[key] || 'pending';
    const item = document.createElement('li');
    item.className = 'stage';
    item.dataset.state = status;
    if (status === 'active') item.setAttribute('aria-current', 'step');

    const num = document.createElement('span');
    num.className = 'stage__num';
    num.setAttribute('aria-hidden', 'true');
    num.textContent = String(index + 1).padStart(2, '0');

    const body = document.createElement('span');
    body.className = 'stage__body';
    const title = document.createElement('strong');
    title.textContent = STAGE_LABELS[key][0];
    const detail = document.createElement('span');
    detail.className = 'stage__detail';
    detail.textContent =
      state.stageDetails[key] ||
      (status === 'pending' ? STAGE_LABELS[key][1] : '');
    body.append(title, detail);

    const mark = document.createElement('span');
    mark.className = 'stage__mark';
    mark.setAttribute('aria-hidden', 'true');
    mark.textContent =
      status === 'done'
        ? '✓'
        : status === 'error'
          ? '!'
          : status === 'active'
            ? '…'
            : '';

    const sr = document.createElement('span');
    sr.className = 'sr-only';
    sr.textContent =
      status === 'done'
        ? t('готово', 'done')
        : status === 'error'
          ? t('ошибка', 'error')
          : status === 'active'
            ? t('выполняется', 'in progress')
            : t('ожидает', 'pending');

    item.append(num, body, mark, sr);
    el.stageList.append(item);
  });
}

function setStage(key, status) {
  if (!STAGE_KEYS.includes(key)) return;
  state.stageStates[key] = status;
  if (status === 'active') {
    const index = STAGE_KEYS.indexOf(key);
    for (const later of STAGE_KEYS.slice(index + 1)) {
      if (state.stageStates[later] !== 'done') {
        state.stageStates[later] = 'pending';
      }
    }
  }
  renderStages();
}

function setStageDetail(key, text) {
  state.stageDetails[key] = text;
  renderStages();
}

function resetStages() {
  state.stageStates = {};
  state.stageDetails = {};
  for (const key of STAGE_KEYS) state.stageStates[key] = 'pending';
  renderStages();
}

function renderPreview() {
  const result = state.result;
  el.previewEmpty.hidden = Boolean(result);
  el.cueList.hidden = !result;
  renderResultInfo();
  el.cueList.replaceChildren();
  transcriptWrap.hidden = !result?.timingIncomplete;
  if (result?.timingIncomplete) transcriptEditor.value = result.transcript;
  if (!result || result.timingIncomplete) return;
  const rows = document.createDocumentFragment();
  result.edits.forEach((draft, index) => {
    const item = document.createElement('li');
    item.className = 'cue';
    const times = document.createElement('div');
    times.className = 'cue__time';
    const update = () => {
      validateCueRow(item, draft, result.duration);
      const cues = result.edits.map((edit) => readCueEdit(edit, result.duration));
      if (cues.every(Boolean)) {
        result.cues = cues.sort((first, second) => first.start - second.start);
        result.bytes = encoder.encode(formatSrt(result.cues));
        result.qualityWarnings = transcriptQualityWarnings(result.cues.map((cue) => cue.text).join('\n'));
      } else {
        result.bytes = null;
      }
      renderResultInfo();
      updateButtons();
    };
    const label = t(`Реплика ${index + 1}`, `Cue ${index + 1}`);
    for (const [key, title] of [['start', t('Начало', 'Start')], ['end', t('Конец', 'End')]]) {
      const field = document.createElement('label');
      field.textContent = title;
      const input = document.createElement('input');
      input.value = draft[key];
      input.setAttribute('aria-label', `${label} · ${title}`);
      input.addEventListener('input', () => {
        draft[key] = input.value;
        update();
      });
      field.append(input);
      times.append(field);
    }
    const input = document.createElement('textarea');
    input.className = 'cue__text';
    input.rows = 2;
    input.value = draft.text;
    input.setAttribute('aria-label', t(`${label} · текст`, `${label} · text`));
    input.addEventListener('input', () => {
      draft.text = input.value;
      update();
    });
    item.append(times, input);
    validateCueRow(item, draft, result.duration);
    rows.append(item);
  });
  el.cueList.append(rows);
}

function validateCueRow(item, draft, duration) {
  const valid = Boolean(readCueEdit(draft, duration));
  item.classList.toggle('cue--invalid', !valid);
  for (const field of item.querySelectorAll('input, textarea')) {
    if (!valid) {
      field.setAttribute('aria-invalid', 'true');
      field.setAttribute('aria-describedby', 'cueError');
    } else {
      field.removeAttribute('aria-invalid');
      field.removeAttribute('aria-describedby');
    }
  }
}

function renderResultInfo() {
  subtitleAI.update();
  const result = state.result;
  qualityNote.hidden = !result?.qualityWarnings?.length;
  qualityNote.textContent = result?.qualityWarnings?.includes('removed-loop')
    ? t('Модель зациклилась при распознавании. Длинный повтор символов или фразы удалён. Сверьте текст с записью или запустите распознавание ещё раз.', 'The speech model got stuck in a loop. A long run of repeated characters or a repeated phrase was removed. Check the text against the recording or run recognition again.')
    : result?.qualityWarnings?.includes('phrase-repetition')
      ? t('В тексте несколько раз подряд повторяется слово или фраза. Это может быть ошибкой распознавания: сверьте текст с записью или запустите распознавание ещё раз.', 'A word or phrase repeats several times in a row. This may be a recognition error: check the text against the recording or run recognition again.')
      : t('В тексте есть повторяющиеся символы или другой алфавит. Проверьте язык и исправьте текст перед использованием.', 'The text contains repeated characters or another script. Check the language and edit the text before using it.');
  el.resultBadge.textContent = state.busy ? t('Работаем', 'Working') : result?.qualityWarnings?.length ? t('Требует проверки', 'Needs review') : result
    ? result.language === state.language ? t('Готово', 'Ready') : t('Предыдущий результат', 'Previous result')
    : t('Локально', 'Local');
  const cues = result?.cues || [];
  el.cueError.hidden = !result || result.timingIncomplete || Boolean(result.bytes);
  el.outCues.textContent = result ? String(cues.length) : '—';
  el.outDuration.textContent = result ? formatDuration(result.duration) : '—';
  el.outLanguage.textContent = result
    ? languageName(result.language, IS_EN ? 'en' : 'ru')
    : '—';
  el.outSize.textContent = result?.timingIncomplete ? formatFileSize(encoder.encode(result.transcript).length, IS_EN ? 'en' : 'ru') : result?.bytes
    ? formatFileSize(result.bytes.byteLength, IS_EN ? 'en' : 'ru')
    : '—';
  el.resultFile.hidden = !result;
  el.resultName.textContent = result ? result.name : '';
  if (result) el.resultName.title = result.name;
  else el.resultName.removeAttribute('title');
  el.resultMeta.textContent = result?.timingIncomplete ? t('TXT без подтверждённых таймкодов. SRT/VTT не создаются.', 'TXT without confirmed timestamps. SRT/VTT are not generated.') : result?.bytes
    ? t(
        `SRT · ${cues.length} реплик(и) · ${formatSrtTime(cues[0].start)} — ${formatSrtTime(cues.at(-1).end)}`,
        `SRT · ${cues.length} cue(s) · ${formatSrtTime(cues[0].start)} — ${formatSrtTime(cues.at(-1).end)}`,
      )
    : '';
}

function updateButtons() {
  const active = document.activeElement;
  const startWasFocused = active === el.startBtn;
  const cancelWasFocused = active === el.cancelBtn;
  const result = Boolean(state.result);
  const running = Boolean(state.queueRun);
  const pendingCount = state.queue.filter((entry) => entry.status === 'pending').length;
  const readyCount = state.queue.filter((entry) => entry.status === 'done' && entry.result?.bytes).length;

  setToolState(el.dropzone, {
    hasFile: state.file, processing: running, success: readyCount,
    partial: state.result?.timingIncomplete || state.result?.qualityWarnings?.length || (readyCount > 0 && readyCount < state.queue.length),
    error: state.failed || state.errors?.length || !el.processError.hidden || (result && !state.result.bytes && !state.result.timingIncomplete),
  });
  el.downloadBtn.hidden = !result;
  const untimed = Boolean(state.result?.timingIncomplete);
  if (untimed) { exportFormat.value = 'txt'; exportFormat.onchange(); }
  for (const option of exportFormat.options) option.disabled = untimed && option.value !== 'txt';
  const canDownload = Boolean(state.result?.bytes || (untimed && state.result.transcript?.trim()));
  el.downloadBtn.disabled = running || !canDownload;
  exportLabel.hidden = !result; exportFormat.disabled = running || !result;
  translationLink.hidden = !state.result?.bytes || running;
  el.zipBtn.hidden = readyCount === 0 || (readyCount === 1 && Boolean(state.result?.bytes));
  el.zipBtn.disabled = el.zipBtn.hidden;
  el.zipBtn.textContent = t(`Скачать готовые SRT в ZIP (${readyCount})`, `Download ready SRTs as ZIP (${readyCount})`);
  el.startBtn.hidden = running;
  el.cancelBtn.hidden = !running;
  el.startBtn.disabled = !state.file || running;
  el.clearAll.disabled = !state.file && !state.busy && !state.result;
  el.languageFieldset.disabled = running;
  el.fileInput.disabled = running;

  let primary = el.startBtn;
  if (!pendingCount && (readyCount || canDownload) && (!result || state.result.language === state.language)) {
    primary = el.zipBtn.hidden ? el.downloadBtn : el.zipBtn;
  }
  for (const button of [el.startBtn, el.downloadBtn, el.zipBtn]) {
    button.classList.toggle('button--primary', !running && button === primary);
    button.classList.toggle('button--ghost', running || button !== primary);
  }

  if (startWasFocused && running) {
    el.cancelBtn.focus();
  } else if (cancelWasFocused && !running) {
    // Only move focus when cancel owned it at the swap. A background finish
    // must not steal focus from wherever the user is working.
    primary.focus();
  }

  if (running) return;
  el.startLabel.textContent = pendingCount > 0 && state.queue.length > 1
    ? t(`Создать субтитры (${pendingCount})`, `Create subtitles (${pendingCount})`)
    : pendingCount === 1
      ? t('Создать субтитры', 'Create subtitles')
      : state.result
    ? t('Распознать снова', 'Transcribe again')
    : state.failed
      ? t('Повторить', 'Try again')
      : t('Создать субтитры', 'Create subtitles');
  el.startBtn.dataset.tip = el.startLabel.textContent;
  setIcon(el.startBtn, state.failed ? 'icon-rotate' : 'icon-play');
}

function setProgress(value, text) {
  el.progressBox.hidden = false;
  const indeterminate = value === null || value === undefined;
  el.progressTrack.classList.toggle('is-indeterminate', indeterminate);
  const percent = indeterminate
    ? 0
    : Math.max(0, Math.min(100, Math.round(value)));
  el.progressBar.style.width = indeterminate ? '100%' : `${percent}%`;
  el.progressPercent.textContent = indeterminate ? '' : `${percent}%`;
  const batch = state.queueRun;
  const position = batch?.indexOf(state.current) ?? -1;
  el.progressText.textContent = position >= 0 && batch.length > 1
    ? t(`Видео ${position + 1} из ${batch.length} · ${text}`, `Video ${position + 1} of ${batch.length} · ${text}`)
    : text || '';
  if (indeterminate) el.progressTrack.removeAttribute('aria-valuenow');
  else el.progressTrack.setAttribute('aria-valuenow', String(percent));
  el.progressTrack.setAttribute('aria-valuetext', text || '');
  if (state.current?.status === 'running') {
    state.current.progress = indeterminate ? null : percent;
    const currentStatus = el.queue.querySelector('[data-state="running"]');
    if (currentStatus) {
      const label = t('Распознаём', 'Transcribing');
      currentStatus.textContent = indeterminate ? label : `${label} · ${percent}%`;
    }
  }
}

function hideProgress() {
  el.progressBox.hidden = true;
  el.progressTrack.classList.remove('is-indeterminate');
  el.progressBar.style.width = '0%';
  el.progressPercent.textContent = '';
  el.progressText.textContent = '';
  el.progressTrack.setAttribute('aria-valuenow', '0');
}

function makeError(code, cause) {
  const error = new Error(code);
  error.code = code;
  if (cause) error.cause = cause;
  return error;
}

function fileErrorMessage(code, file) {
  if (code === 'format') {
    return t(
      'Поддерживаются MP4, MOV, WebM, MKV, AVI, MP3, WAV и M4A. Выберите файл с одним из этих расширений.',
      'MP4, MOV, WebM, MKV, AVI, MP3, WAV and M4A are supported. Choose a file with one of these extensions.',
    );
  }
  if (code === 'size') {
    return t(
      `Файл больше ${INPUT_LIMIT_MIB} МиБ (${formatFileSize(file.size, 'ru')}). ${deviceLimitReason('transcription', { fallbackBytes: MAX_INPUT_BYTES, locale: 'ru' })} Выберите файл меньше лимита.`,
      `The file is larger than ${INPUT_LIMIT_MIB} MiB (${formatFileSize(file.size, 'en')}). ${deviceLimitReason('transcription', { fallbackBytes: MAX_INPUT_BYTES, locale: 'en' })} Choose a smaller file.`,
    );
  }
  if (code === 'too-long') {
    return t(
      `Видео длиннее ${DURATION_LIMIT_MINUTES} минут. ${deviceLimitReason('transcription', { fallbackBytes: MAX_INPUT_BYTES, fallbackSeconds: MAX_DURATION_SECONDS, locale: 'ru', part: 'duration' })} Выберите более короткий ролик.`,
      `The video is longer than ${DURATION_LIMIT_MINUTES} minutes. ${deviceLimitReason('transcription', { fallbackBytes: MAX_INPUT_BYTES, fallbackSeconds: MAX_DURATION_SECONDS, locale: 'en', part: 'duration' })} Choose a shorter clip.`,
    );
  }
  return t(
    'Файл пустой. Выберите другой видеофайл.',
    'The file is empty. Choose another video file.',
  );
}

function errorMessage(code, error) {
  if (code === 'size') return fileErrorMessage('size', state.file || { size: 0 });
  if (code === 'too-long') return fileErrorMessage('too-long', state.file || {});
  if (code === 'format') return fileErrorMessage('format', state.file || {});
  if (code === 'empty') return fileErrorMessage('empty', state.file || {});
  if (code === 'no-audio') {
    return t(
      'В видео не найдена звуковая дорожка. Выберите ролик с речью и звуком.',
      'No audio track was found in the video. Choose a clip with speech and sound.',
    );
  }
  if (code === 'engine') {
    return t(
      'Не удалось загрузить компоненты для подготовки звука. Проверьте интернет-соединение и повторите попытку.',
      'Audio preparation components could not load. Check your internet connection and try again.',
    );
  }
  if (code === 'model') {
    return t(
      'Не удалось загрузить компоненты распознавания речи. Проверьте интернет-соединение и повторите попытку.',
      'Speech recognition components could not load. Check your internet connection and try again.',
    );
  }
  if (code === 'memory') {
    return t(
      'Браузеру не хватило памяти. Закройте лишние вкладки и попробуйте ролик короче или меньшего размера.',
      'The browser ran out of memory. Close other tabs and try a shorter or smaller clip.',
    );
  }
  if (code === 'decode') {
    return t(
      'Файл повреждён или его кодек не поддерживается. Попробуйте другой MP4, MOV, WebM, MKV или AVI.',
      'The file is damaged or its codec is not supported. Try another MP4, MOV, WebM, MKV or AVI.',
    );
  }
  if (code === 'no-speech') {
    return t(
      'Речь не распознана или модель не вернула настоящие метки времени. Проверьте язык речи и громкость, затем попробуйте другой фрагмент.',
      'No speech was recognized, or the model returned no real timestamps. Check the speech language and volume, then try another clip.',
    );
  }
  if (code === 'timeout') {
    return t(
      'Распознавание остановилось: модель слишком долго не отвечала. Попробуйте ещё раз или выберите ролик короче и тише.',
      'Recognition stopped because the model did not respond for too long. Try again or choose a shorter, quieter clip.',
    );
  }
  return t(
    'Не удалось распознать речь. Попробуйте другой файл или повторите запуск.',
    'Speech recognition failed. Try another file or run it again.',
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
    t(
      'Файл выбран. Проверьте длительность и язык речи, затем нажмите «Распознать».',
      'File selected. Check its duration and speech language, then press “Transcribe”.',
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
