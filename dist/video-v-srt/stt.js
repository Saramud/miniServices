/**
 * Pure helpers for “video to SRT”.
 *
 * No DOM, FFmpeg or Transformers.js imports live here. The browser app and the
 * Node tests share the same limits, FFmpeg arguments, cue cleanup and SRT
 * writer, so a downloaded file is exactly what the preview showed.
 */

import { parseTimestamp, SubtitleError } from '../shared/subtitles.js';

/** Limits per clip. Files in a queue are decoded one at a time. */
export const MAX_INPUT_BYTES = 200 * 1024 * 1024;
export const MAX_DURATION_SECONDS = 10 * 60;

/** WAV sample rate required by Whisper. */
export const SAMPLE_RATE = 16000;

/**
 * FFmpeg stops after the limit + 1 second. Anything above MAX + a small
 * tolerance is reported as too long instead of being silently truncated.
 */
export const EXTRACT_LIMIT_SECONDS = MAX_DURATION_SECONDS + 1;
export const DURATION_TOLERANCE_SECONDS = 0.05;

export const INPUT_EXTENSIONS = Object.freeze([
  'mp3', 'wav', 'm4a',
  'mp4',
  'mov',
  'webm',
  'mkv',
  'avi',
]);

export const LANGUAGE_OPTIONS = Object.freeze([
  Object.freeze({ code: 'ru', whisper: 'russian' }),
  Object.freeze({ code: 'en', whisper: 'english' }),
]);

export const STAGE_KEYS = Object.freeze([
  'check',
  'audio',
  'model',
  'speech',
  'srt',
]);

/**
 * Voice activity detection. Frames are short enough to find pauses, while the
 * hysteresis keeps quiet syllables inside a phrase. All values are deliberately
 * conservative: a false negative would hide real speech, so the detector falls
 * back to the whole clip when it sees energy but no clear window.
 */
export const VAD_FRAME_MS = 20;
export const VAD_MIN_SPEECH_SECONDS = 0.2;
export const VAD_MIN_SILENCE_SECONDS = 0.35;
export const VAD_PAD_SECONDS = 0.15;
export const VAD_ABSOLUTE_THRESHOLD = 0.002;
export const VAD_NOISE_MULTIPLIER = 2.2;

/** Whisper works best with windows shorter than its 30-second context. */
export const MAX_CHUNK_SECONDS = 25;
/**
 * Windows already carry a small margin from detectSpeechWindows(); adding a
 * second margin here used to bridge a pause between a noise window and the
 * following phrase, and tiny Whisper then dropped that phrase entirely.
 */
export const CHUNK_PAD_SECONDS = 0;
export const CHUNK_MERGE_GAP_SECONDS = 0.25;

/** A readable subtitle line; two lines are the practical maximum. */
export const SUBTITLE_MAX_CHARS = 42;

/**
 * Cues that are only an annotation or a sound description are not speech.
 * Bracket-only cues are handled by a pattern in isNonSpeechCue().
 */
const NON_SPEECH_ANNOTATIONS = new Set([
  'смех',
  'смех в зале',
  'аплодисменты',
  'аплодисменты в зале',
  'музыка',
  'музыка играет',
  'тишина',
  'шум',
  'звук',
  'laughter',
  'laughs',
  'music',
  'applause',
  'silence',
  'no speech',
  'blank audio',
  'background noise',
]);

/**
 * Tiny Whisper invents these phrases on silence, music and noise. Exact
 * matches are removed; subtitle credits are matched by prefix because they
 * usually include a nickname.
 */
const HALLUCINATION_PHRASES = new Set([
  'продолжение следует',
  'спасибо за просмотр',
  'спасибо за внимание',
  'ставьте лайки',
  'подписывайтесь на канал',
  'не забудьте подписаться',
  'до новых встреч',
  'thank you for watching',
  'thanks for watching',
  'like and subscribe',
  'subscribe to my channel',
  'see you next time',
]);

const HALLUCINATION_PREFIXES = [
  'субтитры сделал',
  'субтитры подготовил',
  'редактор субтитров',
  'корректор субтитров',
  'subtitles by',
  'subtitled by',
  'amara org',
  'dimatorzok',
];

export function fileExtension(name) {
  const match = /\.([a-z0-9]+)$/i.exec(String(name || '').trim());
  return match ? match[1].toLowerCase() : '';
}

export function isSupportedVideoName(name) {
  return INPUT_EXTENSIONS.includes(fileExtension(name));
}

/**
 * Returns an error code or null. Callers localize the code.
 */
export function validateVideoFile(
  { name, size } = {},
  { maxBytes = MAX_INPUT_BYTES } = {},
) {
  if (!isSupportedVideoName(name)) return 'format';
  if (!Number.isFinite(size) || size <= 0) return 'empty';
  if (size > maxBytes) return 'size';
  return null;
}

export function languageOption(value) {
  const code = String(value || '').toLowerCase();
  return LANGUAGE_OPTIONS.find((item) => item.code === code) || null;
}

export function languageName(code, locale = 'ru') {
  const ru = locale !== 'en';
  if (code === 'ru') return ru ? 'Русский' : 'Russian';
  if (code === 'en') return ru ? 'Английский' : 'English';
  return '—';
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const mm = minutes < 10 && hours > 0 ? `0${minutes}` : String(minutes);
  const ss = secs < 10 ? `0${secs}` : String(secs);
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${minutes}:${ss}`;
}

export function formatSeconds(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0 с';
  return `${Math.floor(seconds)} с`;
}

/**
 * One audio stream, mono, 16 kHz PCM. `-t` stops a long source early so the
 * browser never has to decode an hour of audio just to reject it.
 */
export function buildExtractArgs(inputName, outputName, limitSeconds = EXTRACT_LIMIT_SECONDS) {
  const limit = Number.isFinite(limitSeconds) && limitSeconds > 0
    ? limitSeconds
    : EXTRACT_LIMIT_SECONDS;
  return [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-i',
    inputName,
    '-map',
    '0:a:0?',
    '-vn',
    '-sn',
    '-dn',
    '-ac',
    '1',
    '-ar',
    String(SAMPLE_RATE),
    '-c:a',
    'pcm_s16le',
    '-t',
    String(limit),
    '-f',
    'wav',
    outputName,
  ];
}

/**
 * Reads a mono 16-bit PCM WAV written by FFmpeg. The function accepts only the
 * exact format requested above; anything else becomes an `audio` error.
 */
export function parseMono16kWav(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < 44) throw new Error('audio');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (offset, length) => {
    let text = '';
    for (let i = 0; i < length; i += 1) {
      text += String.fromCharCode(view.getUint8(offset + i));
    }
    return text;
  };

  if (ascii(0, 4) !== 'RIFF' || ascii(8, 4) !== 'WAVE') {
    throw new Error('audio');
  }

  let format = null;
  let data = null;
  let offset = 12;
  while (offset + 8 <= view.byteLength) {
    const id = ascii(offset, 4);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === 'fmt ' && body + 16 <= view.byteLength) {
      format = {
        audioFormat: view.getUint16(body, true),
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        bitsPerSample: view.getUint16(body + 14, true),
      };
    } else if (id === 'data') {
      const available = Math.max(0, view.byteLength - body);
      data = { offset: body, size: Math.min(size, available) };
      // A streamed WAV can carry 0xFFFFFFFF; the real size is what is present.
      if (size === 0xffffffff) data.size = available;
    }
    const padded = size + (size % 2);
    if (padded <= 0) break;
    offset = body + padded;
  }

  if (
    !format ||
    !data ||
    format.audioFormat !== 1 ||
    format.channels !== 1 ||
    format.sampleRate !== SAMPLE_RATE ||
    format.bitsPerSample !== 16
  ) {
    throw new Error('audio');
  }

  const sampleCount = Math.floor(data.size / 2);
  if (!sampleCount) throw new Error('no-audio');
  const samples = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    samples[i] = view.getInt16(data.offset + i * 2, true) / 32768;
  }
  return samples;
}

export function audioDurationSeconds(sampleCount, sampleRate = SAMPLE_RATE) {
  if (!Number.isFinite(sampleCount) || sampleCount <= 0) return 0;
  return sampleCount / sampleRate;
}

/**
 * Returns 'no-audio', 'too-long' or null. The tolerance only absorbs WAV
 * container rounding, not extra speech.
 */
export function validateAudioDuration(
  seconds,
  maxDurationSeconds = MAX_DURATION_SECONDS,
) {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'no-audio';
  if (exceedsDurationLimit(seconds, maxDurationSeconds)) return 'too-long';
  return null;
}

/**
 * True only for a known duration above the one-minute limit. Unknown values
 * (N/A in a container, or a browser that cannot preview the video) are not
 * treated as too long; the extraction stage checks them separately.
 */
export function exceedsDurationLimit(
  seconds,
  maxDurationSeconds = MAX_DURATION_SECONDS,
) {
  return (
    Number.isFinite(seconds) &&
    seconds > maxDurationSeconds + DURATION_TOLERANCE_SECONDS
  );
}

/**
 * FFmpeg's input banner contains the container duration even when the video
 * cannot be previewed by the browser. Reading it catches a long video with a
 * short audio track, where the extracted WAV alone would look acceptable.
 *
 * Example line:
 *   Duration: 00:02:14.09, start: 0.000000, bitrate: 812 kb/s
 */
export function parseFfmpegDuration(logLines = []) {
  for (const line of Array.isArray(logLines) ? logLines : []) {
    const match = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(
      String(line || ''),
    );
    if (!match) continue;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    const seconds = Number(match[3]);
    if (![hours, minutes, seconds].every(Number.isFinite)) continue;
    return hours * 3600 + minutes * 60 + seconds;
  }
  return null;
}

export function normalizeCueText(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * A cue that is only a sound description, a music tag or punctuation carries
 * no speech. Parenthetical words inside a real sentence are left untouched.
 */
export function isNonSpeechCue(text) {
  const normalized = normalizeCueText(text);
  if (!normalized) return true;
  if (!/[\p{L}\p{N}]/u.test(normalized)) return true;
  if (/^[\[(].*[\])]$/.test(normalized)) return true;
  const plain = normalized
    .toLowerCase()
    .replace(/[.!?…]+$/g, '')
    .trim();
  return NON_SPEECH_ANNOTATIONS.has(plain);
}

/**
 * Tiny Whisper invents whole phrases on silence and noise. This is a
 * conservative blocklist: only an exact phrase or a known subtitle credit is
 * removed, so ordinary mentions inside a longer sentence survive.
 */
export function isLikelyHallucination(text) {
  const plain = normalizeCueText(text)
    .toLowerCase()
    .replace(/[.!?…,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return false;
  if (HALLUCINATION_PHRASES.has(plain)) return true;
  return HALLUCINATION_PREFIXES.some((prefix) => plain.startsWith(prefix));
}

/**
 * Splits a cue into readable lines without changing a single timestamp.
 * A word longer than the limit stays on its own line; no text is ever dropped.
 */
export function wrapCueText(text, maxChars = SUBTITLE_MAX_CHARS) {
  const normalized = normalizeCueText(text);
  if (!normalized) return [];
  const limit =
    Number.isFinite(maxChars) && maxChars > 8
      ? Math.floor(maxChars)
      : SUBTITLE_MAX_CHARS;
  const lines = [];
  let line = '';

  for (const word of normalized.split(' ')) {
    if (!line) {
      line = word;
    } else if (line.length + 1 + word.length <= limit) {
      line += ` ${word}`;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Keeps only real, ordered, positive-length segments, drops sound tags and
 * known hallucinations, and merges duplicate text at chunk boundaries.
 * No timestamps are interpolated.
 */
export function mergeCues(cues, duration = Number.POSITIVE_INFINITY) {
  const limit =
    Number.isFinite(duration) && duration > 0
      ? duration
      : Number.POSITIVE_INFINITY;
  const cleaned = [];

  for (const cue of Array.isArray(cues) ? cues : []) {
    const text = normalizeCueText(cue?.text);
    if (!text || isNonSpeechCue(text) || isLikelyHallucination(text)) continue;

    const rawStart = cue?.start;
    const rawEnd = cue?.end;
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;

    const start = Math.max(0, Math.round(rawStart * 1000) / 1000);
    const end = Math.min(limit, Math.max(0, Math.round(rawEnd * 1000) / 1000));
    if (end <= start) continue;
    cleaned.push({ start, end, text });
  }

  cleaned.sort((a, b) => a.start - b.start || a.end - b.end);

  const merged = [];
  for (const cue of cleaned) {
    const previous = merged[merged.length - 1];
    if (
      previous &&
      previous.text === cue.text &&
      cue.start <= previous.end + 0.25
    ) {
      previous.end = Math.max(previous.end, cue.end);
    } else {
      merged.push({ ...cue });
    }
  }
  return merged;
}

export function normalizeCues(chunks, duration = Number.POSITIVE_INFINITY) {
  const limit =
    Number.isFinite(duration) && duration > 0
      ? duration
      : Number.POSITIVE_INFINITY;
  const cues = [];

  for (const chunk of Array.isArray(chunks) ? chunks : []) {
    const text = normalizeCueText(chunk?.text);
    const timestamp = chunk?.timestamp;
    if (!text || !Array.isArray(timestamp) || timestamp.length < 2) continue;
    const rawStart = timestamp[0];
    const rawEnd = timestamp[1];
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;

    cues.push({ start: rawStart, end: rawEnd, text });
  }

  return mergeCues(cues, limit);
}

/** Keep meaningful model text even if its timestamps are missing; never invent times. */
export function speechWindowResult(result, duration) {
  const raw = Array.isArray(result?.chunks) ? result.chunks : [];
  const meaningful = raw.filter((chunk) => {
    const text = normalizeCueText(chunk?.text);
    return text && !isNonSpeechCue(text) && !isLikelyHallucination(text);
  });
  const cues = normalizeCues(raw, duration);
  if (meaningful.length) return {
    cues,
    text: meaningful.map((chunk) => normalizeCueText(chunk.text)).join(' '),
    timingIncomplete: meaningful.some((chunk) => normalizeCues([chunk], duration).length === 0),
  };
  const text = raw.length ? '' : normalizeCueText(result?.text);
  const clean = text && !isNonSpeechCue(text) && !isLikelyHallucination(text) ? text : '';
  return { cues, text: clean, timingIncomplete: Boolean(clean) };
}
// Only process model output, never edits. A single foreign word or an
// elongated Russian/English vowel is not evidence of this decoder loop.
const PHRASE_WORD = /[\p{L}\p{N}]+(?:[-'’][\p{L}\p{N}]+)*/gu;
export const PHRASE_LOOP_WARN_REPEATS = 4;
export const PHRASE_LOOP_REMOVE_REPEATS = 8;
const MAX_LOOP_WORDS = 6;

function phraseWords(text) {
  const words = [];
  for (const match of String(text || '').matchAll(PHRASE_WORD)) {
    words.push({ key: match[0].toLocaleLowerCase(), start: match.index, end: match.index + match[0].length });
  }
  return words;
}

function samePhrase(words, left, right, length) {
  for (let offset = 0; offset < length; offset += 1) {
    if (words[left + offset].key !== words[right + offset].key) return false;
  }
  return true;
}

/**
 * Consecutive repeats of a word sequence in model output. A real recording
 * can repeat a word a few times; the long runs here are decoder loops.
 * Ranges are sorted and non-overlapping.
 */
export function findPhraseLoops(text, minRepeats = PHRASE_LOOP_WARN_REPEATS) {
  const threshold = Math.max(2, Math.floor(Number(minRepeats) || PHRASE_LOOP_WARN_REPEATS));
  const words = phraseWords(text);
  const found = [];
  const covered = (start, end) => found.some((loop) => start < loop.endIndex && end > loop.startIndex);
  for (let unit = 1; unit <= MAX_LOOP_WORDS; unit += 1) {
    for (let index = 0; index + unit * threshold <= words.length; index += 1) {
      let repeats = 1;
      while (
        index + (repeats + 1) * unit <= words.length &&
        samePhrase(words, index, index + repeats * unit, unit)
      ) repeats += 1;
      if (repeats < threshold) continue;
      const endIndex = index + repeats * unit;
      if (covered(index, endIndex)) continue;
      found.push({
        startIndex: index,
        endIndex,
        unit,
        repeats,
        start: words[index].start,
        end: words[index + unit - 1].end,
        endAll: words[endIndex - 1].end,
      });
      index = endIndex - 1;
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

export function collapsePhraseLoops(text, minRepeats = PHRASE_LOOP_REMOVE_REPEATS) {
  const source = String(text || '');
  const loops = findPhraseLoops(source, minRepeats);
  if (!loops.length) return { text: source, changed: false };
  let result = '';
  let cursor = 0;
  for (const loop of loops) {
    result += source.slice(cursor, loop.start);
    // Keep the first occurrence, including surrounding punctuation inside it.
    result += source.slice(loop.start, loop.end);
    cursor = loop.endAll;
  }
  result += source.slice(cursor);
  return {
    text: result.replace(/[ \t]{2,}/g, ' ').replace(/ *\n */g, '\n').trim(),
    changed: true,
  };
}

function collapseCueLoops(cues, minRepeats) {
  const result = [];
  for (let index = 0; index < cues.length;) {
    const first = cues[index];
    const key = phraseWords(first.text).map((word) => word.key).join(' ');
    let repeats = 1;
    if (key) {
      while (index + repeats < cues.length) {
        const next = cues[index + repeats];
        const nextKey = phraseWords(next.text).map((word) => word.key).join(' ');
        if (nextKey !== key) break;
        repeats += 1;
      }
    }
    if (repeats >= minRepeats) {
      result.push({ ...first, end: Math.max(first.end, cues[index + repeats - 1].end) });
      index += repeats;
    } else {
      result.push(first);
      index += 1;
    }
  }
  return result.length === cues.length ? { cues: result, changed: false } : { cues: result, changed: true };
}

export function cleanSpeechResult(speech) {
  const loop = /([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])\1{12,}/gu;
  let removed = false;
  function clean(text) {
    let value = String(text || '').replace(loop, ' ');
    if (value !== String(text || '')) removed = true;
    const collapsed = collapsePhraseLoops(value, PHRASE_LOOP_REMOVE_REPEATS);
    if (collapsed.changed) { removed = true; value = collapsed.text; }
    if (value === text) return value;
    return value.replace(/ +/g, ' ').trim();
  }
  const text = clean(speech.text);
  let cues = speech.cues.map((cue) => ({ ...cue, text: clean(cue.text) })).filter((cue) => cue.text);
  const collapsedCues = collapseCueLoops(cues, PHRASE_LOOP_REMOVE_REPEATS);
  if (collapsedCues.changed) { removed = true; cues = collapsedCues.cues; }
  const qualityWarnings = transcriptQualityWarnings(text);
  if (removed) qualityWarnings.push('removed-loop');
  return { ...speech, text, cues, qualityWarnings };
}

export function transcriptQualityWarnings(text) {
  const value = String(text || ''), warnings = [];
  if (/(\p{L})\1{12,}/u.test(value)) warnings.push('repetition');
  if (findPhraseLoops(value, PHRASE_LOOP_WARN_REPEATS).length) warnings.push('phrase-repetition');
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(value)) warnings.push('unexpected-script');
  return warnings;
}

/**
 * A simple RMS lift for quiet recordings. It never attenuates and never
 * invents samples; the peak guard only prevents clipping. This is not EBU
 * R128, but it is deterministic, dependency-free and enough for Whisper.
 */
export function normalizeAudioLevel(
  samples,
  { targetRms = 0.08, maxGain = 6, peakLimit = 0.98 } = {},
) {
  if (!(samples instanceof Float32Array) || samples.length === 0) {
    return samples;
  }

  let sum = 0;
  let peak = 0;
  let dirty = false;

  for (let i = 0; i < samples.length; i += 1) {
    const value = Number.isFinite(samples[i]) ? samples[i] : 0;
    if (!Number.isFinite(samples[i])) dirty = true;
    sum += value * value;
    peak = Math.max(peak, Math.abs(value));
  }

  const rms = Math.sqrt(sum / samples.length);
  if (!(rms > 1e-5) || !(peak > 0)) return samples;

  let gain = Math.min(maxGain, Math.max(1, targetRms / rms));
  if (peak * gain > peakLimit) gain = peakLimit / peak;
  if (!(gain > 1.0001) && !dirty) return samples;

  const output = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const value = Number.isFinite(samples[i]) ? samples[i] : 0;
    output[i] = Math.max(-1, Math.min(1, value * gain));
  }
  return output;
}

/**
 * Finds speech regions without a model. The noise floor raises the threshold
 * on noisy recordings, but it is capped at a fraction of the loudest frame so
 * continuous speech can never be mistaken for silence.
 */
export function detectSpeechWindows(samples, options = {}) {
  if (!(samples instanceof Float32Array) || samples.length === 0) return [];

  const sampleRate =
    Number.isFinite(options.sampleRate) && options.sampleRate > 0
      ? options.sampleRate
      : SAMPLE_RATE;
  const frameMs =
    Number.isFinite(options.frameMs) && options.frameMs > 0
      ? options.frameMs
      : VAD_FRAME_MS;
  const frameSize = Math.max(1, Math.round((sampleRate * frameMs) / 1000));
  const frameCount = Math.floor(samples.length / frameSize);
  const totalDuration = samples.length / sampleRate;

  if (!frameCount) {
    let peak = 0;
    for (const value of samples) peak = Math.max(peak, Math.abs(value));
    return peak >= VAD_ABSOLUTE_THRESHOLD
      ? [{ start: 0, end: totalDuration }]
      : [];
  }

  const rms = new Float32Array(frameCount);
  let maxRms = 0;
  for (let frame = 0; frame < frameCount; frame += 1) {
    let sum = 0;
    const offset = frame * frameSize;
    for (let i = 0; i < frameSize; i += 1) {
      const value = Number.isFinite(samples[offset + i]) ? samples[offset + i] : 0;
      sum += value * value;
    }
    const value = Math.sqrt(sum / frameSize);
    rms[frame] = value;
    maxRms = Math.max(maxRms, value);
  }

  if (!(maxRms >= VAD_ABSOLUTE_THRESHOLD)) return [];

  const sorted = Array.from(rms).sort((a, b) => a - b);
  const noiseFloor = sorted[Math.floor((sorted.length - 1) * 0.2)] || 0;
  const startThreshold = Math.max(
    VAD_ABSOLUTE_THRESHOLD,
    Math.min(noiseFloor * VAD_NOISE_MULTIPLIER, maxRms * 0.3),
  );
  const endThreshold = Math.max(
    VAD_ABSOLUTE_THRESHOLD * 0.5,
    startThreshold * 0.55,
  );
  const minSpeechSeconds =
    Number.isFinite(options.minSpeechSeconds) && options.minSpeechSeconds > 0
      ? options.minSpeechSeconds
      : VAD_MIN_SPEECH_SECONDS;
  const minSilenceSeconds =
    Number.isFinite(options.minSilenceSeconds) && options.minSilenceSeconds > 0
      ? options.minSilenceSeconds
      : VAD_MIN_SILENCE_SECONDS;
  const minSpeechFrames = Math.max(
    1,
    Math.round((minSpeechSeconds * 1000) / frameMs),
  );
  const minSilenceFrames = Math.max(
    1,
    Math.round((minSilenceSeconds * 1000) / frameMs),
  );
  const pad =
    Number.isFinite(options.padSeconds) && options.padSeconds >= 0
      ? options.padSeconds
      : VAD_PAD_SECONDS;

  const raw = [];
  let active = false;
  let startFrame = 0;
  let silenceRun = 0;

  for (let frame = 0; frame < frameCount; frame += 1) {
    if (!active) {
      if (rms[frame] >= startThreshold) {
        active = true;
        startFrame = frame;
        silenceRun = 0;
      }
      continue;
    }

    if (rms[frame] >= endThreshold) {
      silenceRun = 0;
      continue;
    }

    silenceRun += 1;
    if (silenceRun >= minSilenceFrames) {
      const endFrame = frame - silenceRun + 1;
      if (endFrame - startFrame >= minSpeechFrames) {
        raw.push({ startFrame, endFrame });
      }
      active = false;
      silenceRun = 0;
    }
  }

  if (active) {
    if (frameCount - startFrame >= minSpeechFrames) {
      raw.push({ startFrame, endFrame: frameCount });
    }
  }

  if (!raw.length) {
    return maxRms >= startThreshold
      ? [{ start: 0, end: totalDuration }]
      : [];
  }

  const windows = [];
  for (const region of raw) {
    const start = Math.max(
      0,
      (region.startFrame * frameSize) / sampleRate - pad,
    );
    const end = Math.min(
      totalDuration,
      (region.endFrame * frameSize) / sampleRate + pad,
    );
    if (!(end > start)) continue;

    const previous = windows[windows.length - 1];
    if (previous && start - previous.end <= 0.25) {
      previous.end = Math.max(previous.end, end);
    } else {
      windows.push({ start, end });
    }
  }
  return windows;
}

/**
 * Turns speech windows into model inputs. Close windows share one call, and a
 * continuous phrase longer than the model context is split deterministically.
 */
export function buildSpeechChunks(samples, windows, options = {}) {
  if (!(samples instanceof Float32Array) || samples.length === 0) return [];

  const sampleRate =
    Number.isFinite(options.sampleRate) && options.sampleRate > 0
      ? options.sampleRate
      : SAMPLE_RATE;
  const totalDuration = samples.length / sampleRate;
  const maxChunkSeconds =
    Number.isFinite(options.maxChunkSeconds) && options.maxChunkSeconds > 1
      ? options.maxChunkSeconds
      : MAX_CHUNK_SECONDS;
  const pad =
    Number.isFinite(options.padSeconds) && options.padSeconds >= 0
      ? options.padSeconds
      : CHUNK_PAD_SECONDS;
  const mergeGap =
    Number.isFinite(options.mergeGapSeconds) && options.mergeGapSeconds >= 0
      ? options.mergeGapSeconds
      : CHUNK_MERGE_GAP_SECONDS;

  const merged = [];
  for (const window of Array.isArray(windows) ? windows : []) {
    const start = Math.max(0, Number(window?.start) - pad);
    const end = Math.min(totalDuration, Number(window?.end) + pad);
    if (!(end > start)) continue;

    const previous = merged[merged.length - 1];
    if (
      previous &&
      start - previous.end <= mergeGap &&
      end - previous.start <= maxChunkSeconds
    ) {
      previous.end = Math.max(previous.end, end);
    } else {
      merged.push({ start, end });
    }
  }

  const chunks = [];
  for (const window of merged) {
    let start = window.start;
    while (window.end - start > maxChunkSeconds) {
      chunks.push({ start, end: start + maxChunkSeconds });
      start += maxChunkSeconds;
    }
    if (window.end > start) chunks.push({ start, end: window.end });
  }

  return chunks
    .map((chunk) => {
      const startSample = Math.max(
        0,
        Math.floor(chunk.start * sampleRate),
      );
      const endSample = Math.min(
        samples.length,
        Math.ceil(chunk.end * sampleRate),
      );
      return {
        start: startSample / sampleRate,
        end: endSample / sampleRate,
        startSample,
        endSample,
      };
    })
    .filter((chunk) => chunk.endSample > chunk.startSample);
}

export function formatSrtTime(seconds) {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const totalMs = Math.round(safe * 1000);
  const ms = totalMs % 1000;
  const totalSeconds = Math.floor(totalMs / 1000);
  const ss = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const mm = totalMinutes % 60;
  const hh = Math.floor(totalMinutes / 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${
    String(ss).padStart(2, '0')
  },${String(ms).padStart(3, '0')}`;
}

export function formatSrt(cues) {
  const list = Array.isArray(cues) ? cues : [];
  if (!list.length) return '';
  const lines = [];
  let number = 0;

  for (const cue of list) {
    const textLines = wrapCueText(cue?.text);
    if (!textLines.length) continue;
    number += 1;
    lines.push(String(number));
    lines.push(`${formatSrtTime(cue.start)} --> ${formatSrtTime(cue.end)}`);
    lines.push(...textLines);
    lines.push('');
  }

  // A trailing blank line keeps the last cue separated like every other one.
  return number ? `${lines.join('\n')}\n` : '';
}

export function readCueEdit(draft, duration) {
  try {
    const start = parseTimestamp(draft.start);
    const end = parseTimestamp(draft.end);
    const text = String(draft.text).trim();
    if (!text || start >= end || end > Math.round(duration * 1000)) return null;
    return { start: start / 1000, end: end / 1000, text };
  } catch (error) {
    if (error instanceof SubtitleError) return null;
    throw error;
  }
}

/**
 * Download name: `<source base>-<language>.srt`, with filesystem-hostile
 * characters and the original extension removed.
 */
export function outputFileName(originalName, languageCode) {
  const base = String(originalName || '')
    .replace(/\.[^.]+$/, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.\s-]+|[.\s-]+$/g, '')
    .slice(0, 70);
  const lang = languageCode === 'ru' || languageCode === 'en' ? languageCode : 'sub';
  return `${base || 'video'}-${lang}.srt`;
}

/**
 * Maps the short log tail from FFmpeg to a cause the page can explain. The
 * extractor only deals with audio, so “no stream” means no audio here.
 */
export function classifyExtractionFailure(logLines = []) {
  const text = logLines.join('\n').toLowerCase();
  if (
    /cannot allocate memory|out of memory|memory access out of bounds|abort\(/.test(
      text,
    )
  ) {
    return 'memory';
  }
  if (
    /does not contain any stream|matches no streams|could not find stream|no audio|audio stream/.test(
      text,
    )
  ) {
    return 'no-audio';
  }
  if (
    /invalid data found|moov atom not found|could not find codec|decoder|error while decoding|corrupt/.test(
      text,
    )
  ) {
    return 'decode';
  }
  return 'audio';
}

/**
 * Maps a worker failure to the same small error vocabulary the UI localizes.
 */
export function classifySpeechFailure(message) {
  const text = String(message || '').toLowerCase();
  if (
    /cannot allocate memory|out of memory|memory access out of bounds|allocation failed|abort\(/.test(
      text,
    )
  ) {
    return 'memory';
  }
  if (
    /no speech|no text|empty transcript|no cues|timestamps/.test(text)
  ) {
    return 'no-speech';
  }
  if (/timed out|timeout/.test(text)) {
    return 'timeout';
  }
  if (
    /fetch|404|failed to load|model|wasm|onnx|unable to load/.test(text)
  ) {
    return 'model';
  }
  return 'speech';
}
