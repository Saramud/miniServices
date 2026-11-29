import { initLanguage } from '../shared/lang.js';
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
import {
  MAX_INPUT_BYTES,
  STAGE_KEYS,
  buildExtractArgs,
  buildSpeechChunks,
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
  audioDurationSeconds,
  validateAudioDuration,
  validateVideoFile,
} from './stt.js';
import {
  NativeAudioError,
  canDecodeAudioNatively,
  decodeAudioNatively,
} from './audio.js';
import { isActiveView } from '../shared/nav-guard.js';

if (isActiveView(import.meta.url)) {

const IS_EN = String(document.documentElement.lang || 'ru')
  .toLowerCase()
  .startsWith('en');
const t = (ru, en) => (IS_EN ? en : ru);
const $ = (id) => document.getElementById(id);

// The converter already vendors a pinned, single-threaded FFmpeg.wasm. This
// tool imports that same runtime from the same origin instead of copying it.
const FFMPEG_MODULE_URL = new URL(
  '../konvertirovat-video/vendor/ffmpeg/index.js',
  import.meta.url,
).href;
const CORE_URL = new URL(
  '../konvertirovat-video/vendor/core/ffmpeg-core.js',
  import.meta.url,
).href;
const WASM_URL = new URL(
  '../konvertirovat-video/vendor/core/ffmpeg-core.wasm',
  import.meta.url,
).href;
const WORKER_URL = new URL('./worker.js', import.meta.url);

const STAGE_LABELS = {
  check: [t('Проверяем файл', 'Checking the file'), t('Лимиты и длительность', 'Limits and duration')],
  audio: [t('Извлекаем звук', 'Extracting audio'), t('Моно, 16 кГц', 'Mono, 16 kHz')],
  model: [t('Загружаем модель', 'Loading the model'), t('Whisper tiny, локально', 'Whisper tiny, local')],
  speech: [t('Распознаём речь', 'Recognizing speech'), t('Метки времени от модели', 'Timestamps from the model')],
  srt: [t('Собираем SRT', 'Building the SRT'), t('Проверенный файл', 'Verified file')],
};

const el = {
  fileInput: $('fileInput'),
  dropzone: $('dropzone'),
  dropTitle: $('dropTitle'),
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
};

// Bind state to this page's body. document.body is whichever page is visible
// after a client-side navigation, not necessarily the cached tool page.
const pageBody = el.dropzone.closest('body');

const state = {
  file: null,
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
  startedAt: 0,
  inferenceTimer: 0,
  jobId: '',
};

let unloading = false;

init();

function init() {
  initLanguage();
  resetStages();
  setLanguage(state.language);

  el.fileInput.addEventListener('change', (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length) return;
    if (files.length > 1) {
      state.errors = [
        t(
          'Можно выбрать только один файл. Взят первый из списка.',
          'Only one file can be transcribed. The first one was used.',
        ),
      ];
    } else {
      state.errors = [];
    }
    selectFile(files[0]);
  });

  el.dropzone.addEventListener('dragenter', onDragEnter);
  el.dropzone.addEventListener('dragover', onDragEnter);
  el.dropzone.addEventListener('dragleave', onDragLeave);
  el.dropzone.addEventListener('dragend', onDragLeave);
  el.dropzone.addEventListener('drop', onDrop);

  for (const radio of document.querySelectorAll('input[name="speechLanguage"]')) {
    radio.addEventListener('change', () => {
      if (radio.checked) {
        setLanguage(radio.value);
        if (state.result) {
          state.result = null;
          state.failed = false;
          clearProcessError();
          setSelectedFileStatus();
          setProcessStatus(
            t(
              'Язык речи изменён. Запустите распознавание снова, чтобы получить новый SRT.',
              'Speech language changed. Run recognition again to get a matching SRT.',
            ),
          );
          render();
        }
      }
    });
  }

  el.clearAll.addEventListener('click', clearAll);
  el.startBtn.addEventListener('click', start);
  el.cancelBtn.addEventListener('click', () => cancelActive());
  el.downloadBtn.addEventListener('click', downloadResult);

  window.addEventListener('pagehide', () => {
    unloading = true;
    if (state.busy) interruptJob(state.jobId);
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

function onDragEnter(event) {
  event.preventDefault();
  event.stopPropagation();
  el.dropzone.classList.add('is-dragging');
}

function onDragLeave(event) {
  event.preventDefault();
  event.stopPropagation();
  if (event.relatedTarget && el.dropzone.contains(event.relatedTarget)) return;
  el.dropzone.classList.remove('is-dragging');
}

function onDrop(event) {
  event.preventDefault();
  event.stopPropagation();
  el.dropzone.classList.remove('is-dragging');
  const files = Array.from(event.dataTransfer?.files || []);
  if (!files.length) return;
  if (files.length > 1) {
    state.errors = [
      t(
        'Можно выбрать только один файл. Взят первый из списка.',
        'Only one file can be transcribed. The first one was used.',
      ),
    ];
  } else {
    state.errors = [];
  }
  selectFile(files[0]);
}

function selectFile(file) {
  const error = validateVideoFile(file);
  if (error) {
    state.errors = [fileErrorMessage(error, file)];
    renderErrors();
    setProcessStatus('');
    return;
  }

  if (state.busy) cancelActive({ silent: true });
  state.fileToken += 1;
  const token = state.fileToken;

  state.file = file;
  state.meta = null;
  state.failed = false;
  state.result = null;
  state.logTail = [];
  state.errors = [];
  clearProcessError();
  setProcessStatus('');
  hideProgress();
  resetStages();
  setSelectedFileStatus();
  render();
  renderErrors();

  readVideoMetadata(file).then((meta) => {
    if (token !== state.fileToken || state.file !== file) return;
    state.meta = meta;
    if (isKnownTooLong()) {
      state.errors = [fileErrorMessage('too-long', file)];
      renderErrors();
    }
    render();
  });
}

function isKnownTooLong() {
  return exceedsDurationLimit(state.meta?.duration);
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
  if (isKnownTooLong()) {
    state.failed = true;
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
  state.startedAt = Date.now();
  state.jobId = startJob({
    tool: 'video-srt',
    route: location.pathname,
    detail: state.file.name,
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
  let ffmpeg = null;
  let worker = null;

  try {
    setStageDetail('check', t('Проверяем расширение и вес', 'Checking extension and size'));
    if (file.size > MAX_INPUT_BYTES) throw makeError('size');
    setStage('check', 'done');

    setStage('audio', 'active');
    setStageDetail('audio', t('Готовим звук…', 'Preparing audio…'));
    setProgress(null, t('Готовим извлечение звука…', 'Preparing audio extraction…'));

    const decoded = await prepareAudio(file, token, inputName, outputName);
    if (token !== state.token) return;
    ffmpeg = decoded.ffmpeg || null;
    const duration = decoded.duration;
    const samples = normalizeAudioLevel(decoded.samples);

    setProgress(100, t('Звук готов: 100%', 'Audio ready: 100%'));
    setStage('audio', 'done');
    setStageDetail(
      'audio',
      `${formatDuration(duration)} · 16 kHz · mono · ${
        decoded.source === 'native'
          ? t('браузер', 'browser')
          : t('FFmpeg', 'FFmpeg')
      }`,
    );

    // Pauses are found without a model; each window is transcribed on its own,
    // so silence between phrases never reaches Whisper.
    const windows = detectSpeechWindows(samples);
    if (!windows.length) throw makeError('no-speech');
    const chunks = buildSpeechChunks(samples, windows);
    if (!chunks.length) throw makeError('no-speech');

    setStage('model', 'active');
    setStageDetail(
      'model',
      t('Whisper tiny · только с этого сайта', 'Whisper tiny · same origin'),
    );
    setProgress(
      0,
      t(
        'Первый запуск загружает локальную модель (~50 МБ)…',
        'The first run loads the local model (~50 MB)…',
      ),
    );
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
    const srt = formatSrt(speech.cues);
    if (!srt) throw makeError('no-speech');
    const blob = new Blob([srt], {
      type: 'application/x-subrip;charset=utf-8',
    });
    const name = outputFileName(file.name, state.language);
    if (token !== state.token) return;

    state.result = {
      token,
      blob,
      name,
      cues: speech.cues,
      duration: speech.duration,
      language: state.language,
      elapsedMs: speech.elapsedMs,
    };
    state.failed = false;
    setStage('srt', 'done');
    setStageDetail('srt', t('SRT готов', 'SRT is ready'));
    setProgress(100, t('Готово: 100%', 'Done: 100%'));
    finishJob(state.jobId);
    clearInput();
    setFileStatus(
      t(
        'Речь распознана. SRT готов к скачиванию.',
        'Speech recognized. The SRT is ready to download.',
      ),
      'is-success',
    );
    setProcessStatus(
      t(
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
    if (ffmpeg && state.ffmpeg === ffmpeg && ffmpeg.loaded) {
      await safeDelete(ffmpeg, inputName);
      await safeDelete(ffmpeg, outputName);
    }
    if (token === state.token) {
      state.busy = false;
      state.progressToken = null;
      stopInferenceTimer();
      render();
      updateButtons();
    }
  }
}

function failWith(code, error) {
  state.failed = true;
  state.result = null;
  hideProgress();
  stopInferenceTimer();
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
    !exceedsDurationLimit(knownDuration);

  if (nativeCandidate) {
    setStageDetail(
      'audio',
      t('Декодируем звук в браузере…', 'Decoding audio in the browser…'),
    );
    try {
      const native = await decodeAudioNatively(file);
      if (token !== state.token) throw makeError('cancelled');
      return {
        samples: native.samples,
        duration: native.duration,
        source: 'native',
        ffmpeg: null,
      };
    } catch (error) {
      if (token !== state.token) throw makeError('cancelled');
      if (error instanceof NativeAudioError && error.code === 'too-long') {
        throw makeError('too-long');
      }
      // Any other native failure falls back to FFmpeg below.
    }
  }

  setStageDetail('audio', t('Загружаем FFmpeg.wasm…', 'Loading FFmpeg.wasm…'));
  const module = await import(FFMPEG_MODULE_URL).catch(() => {
    throw makeError('engine');
  });
  if (token !== state.token) throw makeError('cancelled');

  if (!state.ffmpeg) {
    const instance = new module.FFmpeg();
    instance.on('log', onFfmpegLog);
    instance.on('progress', onFfmpegProgress);
    state.ffmpeg = instance;
  }
  const ffmpeg = state.ffmpeg;

  if (!ffmpeg.loaded) {
    await ffmpeg
      .load({ coreURL: CORE_URL, wasmURL: WASM_URL })
      .catch(() => {
        throw makeError('engine');
      });
  }
  if (token !== state.token) throw makeError('cancelled');

  setStageDetail('audio', t('Читаем видеофайл…', 'Reading the video file…'));
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (token !== state.token) throw makeError('cancelled');

  await ffmpeg.writeFile(inputName, bytes);
  if (token !== state.token) throw makeError('cancelled');

  state.progressToken = token;
  setProgress(0, t('Извлекаем звук… 0%', 'Extracting audio… 0%'));
  const exitCode = await ffmpeg.exec(buildExtractArgs(inputName, outputName));
  if (token !== state.token) throw makeError('cancelled');
  if (exitCode !== 0) {
    throw makeError(classifyExtractionFailure(state.logTail));
  }

  // FFmpeg's input banner reports the container duration. This rejects a
  // long video whose audio track is shorter than the video, even when the
  // browser cannot preview the container.
  if (exceedsDurationLimit(state.inputDuration)) {
    throw makeError('too-long');
  }

  const wav = await ffmpeg.readFile(outputName);
  if (token !== state.token) throw makeError('cancelled');
  const samples = parseMono16kWav(wav);
  const duration = audioDurationSeconds(samples.length);
  const durationError = validateAudioDuration(duration);
  if (durationError) throw makeError(durationError);

  await safeDelete(ffmpeg, inputName);
  await safeDelete(ffmpeg, outputName);
  if (token !== state.token) throw makeError('cancelled');

  return { samples, duration, source: 'ffmpeg', ffmpeg };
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
  let elapsedMs = 0;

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
          elapsedMs += Math.max(0, Number(result.elapsedMs) || 0);
        }),
      Promise.resolve(),
    )
    .then(() => {
      const merged = mergeCues(cues, totalDuration);
      if (!merged.length) throw makeError('no-speech');
      return { cues: merged, duration: totalDuration, elapsedMs };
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
          const file = shortModelName(message.file);
          const percent = Math.round(Number(message.progress) || 0);
          if (file) {
            setStageDetail(
              'model',
              `${file}${percent ? ` · ${percent}%` : ''}`,
            );
            setProgress(
              percent,
              t(
                `Загружаем модель: ${file} ${percent}%`,
                `Loading model: ${file} ${percent}%`,
              ),
            );
          } else {
            setProgress(
              null,
              t('Загружаем модель…', 'Loading the model…'),
            );
          }
        } else if (message.stage === 'speech') {
          setStage('model', 'done');
          setStage('speech', 'active');
          const elapsed = Math.max(0, Math.floor(Number(message.elapsed) || 0));
          const label =
            total > 1
              ? t(
                  `Фрагмент ${index + 1} из ${total} · ${elapsed} с`,
                  `Window ${index + 1} of ${total} · ${elapsed} s`,
                )
              : t(
                  `Распознаём речь… ${elapsed} с`,
                  `Recognizing speech… ${elapsed} s`,
                );
          setStageDetail('speech', label);
          const percent =
            total > 1 ? Math.round((index / total) * 100) : null;
          setProgress(percent, label);
          updateJob(state.jobId, 0.35 + (index / total) * 0.55);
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

function shortModelName(file) {
  const name = String(file || '');
  if (!name) return '';
  return name.split('/').pop();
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
  if (!state.busy || state.progressToken === null) return;
  const value = Number(data?.progress);
  if (!Number.isFinite(value)) return;
  const bounded = Math.min(1, Math.max(0, value));
  if (bounded < state.lastProgress) return;
  state.lastProgress = Math.max(state.lastProgress, bounded);
  const percent = Math.round(state.lastProgress * 100);
  setStageDetail('audio', t(`Извлечение звука · ${percent}%`, `Audio extraction · ${percent}%`));
  // Audio extraction is roughly the first third of the job; recognition has no
  // measurable percentage, so the badge stays indeterminate afterwards.
  updateJob(state.jobId, state.lastProgress * 0.35);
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
  stopInferenceTimer();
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
  state.result = null;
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

function downloadResult() {
  const result = state.result;
  if (!result || result.token !== state.token) return;
  triggerDownload(result.blob, result.name);
}

function clearAll() {
  cancelActive({ silent: true });
  releaseFfmpeg();
  releaseWorker();
  state.fileToken += 1;
  state.file = null;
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
  renderStages();
  renderPreview();
  updateButtons();
}

function renderFileCard() {
  const file = state.file;
  pageBody.dataset.hasFile = file ? 'true' : 'false';
  el.selectedFile.hidden = !file;
  el.dropTitle.textContent = file
    ? t('Выбрать другой видеофайл', 'Choose another video file')
    : t('Выбрать видеофайл', 'Choose a video file');
  el.dropSub.textContent = file
    ? t('или перетащите новый файл сюда', 'or drop a new file here')
    : t('или перетащите один файл сюда', 'or drop one file into this area');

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
    parts.push(t('длительность проверим в FFmpeg', 'duration checked by FFmpeg'));
  }
  if (isKnownTooLong()) {
    parts.push(t('длиннее 60 секунд', 'longer than 60 seconds'));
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
  const cues = result?.cues || [];
  el.previewEmpty.hidden = Boolean(result);
  el.cueList.hidden = !result;
  el.resultBadge.textContent = state.busy
    ? t('Работаем', 'Working')
    : result
      ? t('Готово', 'Ready')
      : t('Локально', 'Local');

  el.outCues.textContent = result ? String(cues.length) : '—';
  el.outDuration.textContent = result ? formatDuration(result.duration) : '—';
  el.outLanguage.textContent = result
    ? languageName(result.language, IS_EN ? 'en' : 'ru')
    : '—';
  el.outSize.textContent = result
    ? formatFileSize(result.blob.size, IS_EN ? 'en' : 'ru')
    : '—';
  el.resultFile.hidden = !result;
  el.resultName.textContent = result ? result.name : '';
  if (result) el.resultName.title = result.name;
  else el.resultName.removeAttribute('title');
  el.resultMeta.textContent = result
    ? t(
        `SRT · ${cues.length} реплик(и) · ${formatSrtTime(cues[0].start)} — ${formatSrtTime(cues.at(-1).end)}`,
        `SRT · ${cues.length} cue(s) · ${formatSrtTime(cues[0].start)} — ${formatSrtTime(cues.at(-1).end)}`,
      )
    : '';

  el.cueList.replaceChildren();
  if (!result) return;
  for (const cue of cues) {
    const item = document.createElement('li');
    item.className = 'cue';
    const time = document.createElement('span');
    time.className = 'cue__time';
    time.textContent = `${formatSrtTime(cue.start)} → ${formatSrtTime(cue.end)}`;
    const text = document.createElement('p');
    text.className = 'cue__text';
    text.textContent = cue.text;
    item.append(time, text);
    el.cueList.append(item);
  }
}

function updateButtons() {
  const active = document.activeElement;
  const startWasFocused = active === el.startBtn;
  const cancelWasFocused = active === el.cancelBtn;
  const result = Boolean(state.result);
  const tooLong = isKnownTooLong();

  el.downloadBtn.hidden = !result;
  el.downloadBtn.disabled = !result;
  el.startBtn.hidden = state.busy;
  el.cancelBtn.hidden = !state.busy;
  el.startBtn.disabled = !state.file || state.busy || tooLong;
  el.clearAll.disabled = !state.file && !state.busy && !state.result;
  el.languageFieldset.disabled = state.busy;

  // Download is the primary action once a result exists; retry becomes a
  // secondary action in the same stack.
  el.startBtn.classList.toggle('button--primary', !result);
  el.startBtn.classList.toggle('button--ghost', result);

  if (startWasFocused && state.busy) {
    el.cancelBtn.focus();
  } else if (cancelWasFocused && !state.busy) {
    // Only move focus when cancel owned it at the swap. A background finish
    // must not steal focus from wherever the user is working.
    if (result) el.downloadBtn.focus();
    else el.startBtn.focus();
  }

  if (state.busy) return;
  el.startLabel.textContent = state.result
    ? t('Распознать снова', 'Transcribe again')
    : state.failed
      ? t('Повторить', 'Try again')
      : t('Распознать речь в SRT', 'Transcribe speech to SRT');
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
  el.progressText.textContent = text || '';
  el.progressTrack.setAttribute(
    'aria-valuenow',
    indeterminate ? '0' : String(percent),
  );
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

function stopInferenceTimer() {
  if (state.inferenceTimer) {
    window.clearInterval(state.inferenceTimer);
    state.inferenceTimer = 0;
  }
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
      'Поддерживаются MP4, MOV, WebM, MKV и AVI. Выберите файл с одним из этих расширений.',
      'MP4, MOV, WebM, MKV and AVI are supported. Choose a file with one of these extensions.',
    );
  }
  if (code === 'size') {
    return t(
      `Файл больше 50 МиБ (${formatFileSize(file.size, 'ru')}). Выберите файл меньше лимита.`,
      `The file is larger than 50 MiB (${formatFileSize(file.size, 'en')}). Choose a smaller file.`,
    );
  }
  if (code === 'too-long') {
    return t(
      'Видео длиннее 60 секунд. Для этого инструмента нужен ролик до одной минуты.',
      'The video is longer than 60 seconds. This tool accepts clips up to one minute.',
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
      'Не удалось загрузить локальный FFmpeg.wasm. Проверьте, что файлы сайта доступны, и обновите страницу. Видео никуда не отправлялось.',
      'The local FFmpeg.wasm could not be loaded. Check that the site files are reachable and reload the page. The video was never uploaded.',
    );
  }
  if (code === 'model') {
    return t(
      'Не удалось загрузить локальную модель Whisper. Проверьте папку vendor/whisper в dist и обновите страницу. Файл не отправлялся в сеть.',
      'The local Whisper model could not be loaded. Check the vendor/whisper folder in dist and reload the page. The file was never uploaded.',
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
