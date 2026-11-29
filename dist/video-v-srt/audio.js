/**
 * Browser-only audio decoding for “video to SRT”.
 *
 * A supported MP4, MOV or WebM can be decoded by the browser itself, which
 * avoids loading the ~32 MB FFmpeg.wasm runtime for the common case. MKV, AVI
 * and rare codecs still fall back to FFmpeg. This module is intentionally kept
 * out of stt.js so the pure helpers remain runnable in Node tests.
 */

import {
  DURATION_TOLERANCE_SECONDS,
  MAX_DURATION_SECONDS,
  SAMPLE_RATE,
} from './stt.js';

export class NativeAudioError extends Error {
  constructor(code) {
    super(code);
    this.name = 'NativeAudioError';
    this.code = code;
  }
}

function offlineContext(channels, length, sampleRate) {
  const Context =
    globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  if (typeof Context !== 'function') {
    throw new NativeAudioError('unsupported');
  }
  try {
    return new Context(channels, length, sampleRate);
  } catch {
    throw new NativeAudioError('unsupported');
  }
}

export function canDecodeAudioNatively() {
  try {
    offlineContext(1, 1, SAMPLE_RATE);
    return true;
  } catch {
    return false;
  }
}

/**
 * Decodes the first audio track, downmixes it to mono, resamples it to 16 kHz
 * and returns plain Float32 samples. The caller must have checked the container
 * duration first: decodeAudioData() decodes the whole track and cannot stop
 * after a time limit.
 *
 * @param {File|Blob} file
 * @param {{maxDurationSeconds?: number}} [options]
 * @returns {Promise<{samples: Float32Array, duration: number, source: 'native'}>}
 */
export async function decodeAudioNatively(
  file,
  { maxDurationSeconds = MAX_DURATION_SECONDS } = {},
) {
  if (!file || typeof file.arrayBuffer !== 'function') {
    throw new NativeAudioError('unsupported');
  }

  let bytes;
  try {
    bytes = await file.arrayBuffer();
  } catch {
    throw new NativeAudioError('unsupported');
  }

  let decoded;
  try {
    const context = offlineContext(1, 1, SAMPLE_RATE);
    decoded = await context.decodeAudioData(bytes);
  } catch {
    throw new NativeAudioError('unsupported');
  }

  if (!decoded || !(decoded.duration > 0)) {
    throw new NativeAudioError('empty');
  }

  const tolerance = DURATION_TOLERANCE_SECONDS;
  if (decoded.duration > maxDurationSeconds + tolerance) {
    throw new NativeAudioError('too-long');
  }

  // Rendering into a mono context both downmixes and resamples. Clamp the
  // length so a malformed container cannot allocate an unbounded buffer.
  const frames = Math.max(
    1,
    Math.min(
      Math.ceil((maxDurationSeconds + tolerance) * SAMPLE_RATE),
      Math.ceil(decoded.duration * SAMPLE_RATE),
    ),
  );

  let rendered;
  try {
    const context = offlineContext(1, frames, SAMPLE_RATE);
    const source = context.createBufferSource();
    source.buffer = decoded;
    source.connect(context.destination);
    source.start(0);
    rendered = await context.startRendering();
  } catch {
    throw new NativeAudioError('unsupported');
  }

  if (!rendered || !(rendered.length > 0)) {
    throw new NativeAudioError('empty');
  }

  const samples = new Float32Array(rendered.length);
  try {
    rendered.copyFromChannel(samples, 0);
  } catch {
    const channel = rendered.getChannelData(0);
    samples.set(channel.subarray(0, samples.length));
  }

  let peak = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const value = Number.isFinite(samples[i]) ? samples[i] : 0;
    samples[i] = value;
    peak = Math.max(peak, Math.abs(value));
  }

  // An exact zero usually means the browser recognised the container but not
  // the codec. Let FFmpeg try instead of silently producing an empty SRT.
  if (!(peak > 0)) throw new NativeAudioError('empty');

  const duration = samples.length / SAMPLE_RATE;
  if (duration > maxDurationSeconds + tolerance) {
    throw new NativeAudioError('too-long');
  }

  return { samples, duration, source: 'native' };
}
