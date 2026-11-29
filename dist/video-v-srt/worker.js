/**
 * Local speech-recognition worker.
 *
 * Nothing here contacts a CDN. The Transformers.js bundle, ONNX Runtime WASM
 * and the quantized Whisper tiny model are fetched from this same directory
 * only when the user starts a transcription. The ONNX worker is kept on one
 * thread, so SharedArrayBuffer and COOP/COEP headers are not required.
 */

import {
  classifySpeechFailure,
  normalizeCues,
} from './stt.js';

const MODEL_ID = 'onnx-community/whisper-tiny';
const RUNTIME_URL = new URL(
  './vendor/whisper/transformers.min.js',
  import.meta.url,
).href;
const RUNTIME_DIR = new URL('./vendor/whisper/', import.meta.url).href;
const MODEL_ROOT = new URL('./vendor/whisper/models/', import.meta.url).href;

let transcriberPromise = null;
let runtimePromise = null;
let busy = false;

self.addEventListener('message', (event) => {
  const message = event.data;
  if (!message || message.type !== 'transcribe') return;
  transcribe(message).catch((error) => {
    post({
      type: 'error',
      code: classifySpeechFailure(error?.message),
      message: String(error?.message || error || ''),
    });
  });
});

async function loadRuntime() {
  if (!runtimePromise) {
    runtimePromise = import(RUNTIME_URL).then((module) => {
      const { env } = module;

      // Same-origin only: never fall back to a remote host or a CDN.
      env.allowRemoteModels = false;
      env.allowLocalModels = true;
      env.localModelPath = MODEL_ROOT;
      env.useBrowserCache = false;
      env.useFSCache = false;

      // A single WASM thread works without cross-origin isolation. The ORT
      // JS/WASM pair lives beside this worker and is addressed by same-origin
      // URL, not by the package's default CDN path.
      env.backends.onnx.wasm = env.backends.onnx.wasm || {};
      env.backends.onnx.wasm.wasmPaths = RUNTIME_DIR;
      env.backends.onnx.wasm.numThreads = 1;
      env.backends.onnx.wasm.proxy = false;
      env.backends.onnx.wasm.simd = true;
      if ('logLevel' in env.backends.onnx) {
        env.backends.onnx.logLevel = 'error';
      }

      return module;
    });
  }
  return runtimePromise;
}

async function getTranscriber() {
  if (!transcriberPromise) {
    const { pipeline } = await loadRuntime();
    transcriberPromise = pipeline('automatic-speech-recognition', MODEL_ID, {
      dtype: 'q8',
      device: 'wasm',
      local_files_only: true,
      progress_callback: (progress) => {
        if (progress?.status !== 'progress') return;
        post({
          type: 'status',
          stage: 'model',
          file: String(progress.file || ''),
          progress: Number(progress.progress) || 0,
          loaded: Number(progress.loaded) || 0,
          total: Number(progress.total) || 0,
        });
      },
    }).catch((error) => {
      transcriberPromise = null;
      throw error;
    });
  }
  return transcriberPromise;
}

async function transcribe(message) {
  if (busy) {
    post({ type: 'error', code: 'speech', message: 'busy' });
    return;
  }
  busy = true;
  const started = Date.now();
  let ticker = 0;

  try {
    const audio = message.audio;
    if (!(audio instanceof Float32Array) || audio.length === 0) {
      throw new Error('no audio');
    }
    const duration = Number(message.duration);
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new Error('no audio');
    }

    post({ type: 'status', stage: 'model', progress: 0 });
    const transcriber = await getTranscriber();

    post({ type: 'status', stage: 'speech', elapsed: 0 });
    ticker = self.setInterval(() => {
      post({
        type: 'status',
        stage: 'speech',
        elapsed: (Date.now() - started) / 1000,
      });
    }, 1000);

    const language = message.language === 'en' ? 'english' : 'russian';
    const result = await transcriber(audio, {
      language,
      task: 'transcribe',
      return_timestamps: true,
      chunk_length_s: 30,
      // Overlapping windows help the merge step keep words at the boundary.
      stride_length_s: 5,
      force_full_sequences: false,
    });

    const offset =
      Number.isFinite(Number(message.offset)) && Number(message.offset) > 0
        ? Number(message.offset)
        : 0;
    const rawChunks = Array.isArray(result?.chunks) ? result.chunks : [];
    const cues = normalizeCues(rawChunks, duration).map((cue) => ({
      ...cue,
      start: cue.start + offset,
      end: cue.end + offset,
    }));
    // An empty window is normal after VAD and after the annotation filter.
    // Only a real text result without any usable timestamp is an error; a
    // single filtered noise window must not abort the whole recording.
    const hasTimestampedChunk = rawChunks.some((chunk) => {
      const timestamp = chunk?.timestamp;
      return (
        Array.isArray(timestamp) &&
        timestamp.length >= 2 &&
        Number.isFinite(Number(timestamp[0])) &&
        Number.isFinite(Number(timestamp[1])) &&
        Number(timestamp[1]) > Number(timestamp[0])
      );
    });
    if (
      !cues.length &&
      !hasTimestampedChunk &&
      String(result?.text || '').trim()
    ) {
      throw new Error('timestamps unavailable');
    }

    post({
      type: 'done',
      cues,
      text: String(result?.text || '').trim(),
      duration,
      offset,
      elapsedMs: Date.now() - started,
    });
  } finally {
    if (ticker) self.clearInterval(ticker);
    busy = false;
  }
}

function post(message) {
  self.postMessage(message);
}
