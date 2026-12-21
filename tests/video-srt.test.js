import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  DURATION_TOLERANCE_SECONDS,
  EXTRACT_LIMIT_SECONDS,
  MAX_DURATION_SECONDS,
  MAX_INPUT_BYTES,
  SAMPLE_RATE,
  STAGE_KEYS,
  SUBTITLE_MAX_CHARS,
  audioDurationSeconds,
  buildExtractArgs,
  buildSpeechChunks,
  cleanSpeechResult,
  classifyExtractionFailure,
  classifySpeechFailure,
  detectSpeechWindows,
  exceedsDurationLimit,
  fileExtension,
  formatDuration,
  formatSrt,
  formatSrtTime,
  isLikelyHallucination,
  isNonSpeechCue,
  isSupportedVideoName,
  languageName,
  languageOption,
  mergeCues,
  normalizeAudioLevel,
  normalizeCues,
  speechWindowResult,
  transcriptQualityWarnings,
  outputFileName,
  parseFfmpegDuration,
  parseMono16kWav,
  readCueEdit,
  validateAudioDuration,
  validateVideoFile,
  wrapCueText,
} from '../dist/video-v-srt/stt.js';

import {
  MODEL,
  MODEL_FILES,
  RUNTIME_FILES,
} from '../scripts/vendor-stt.js';

const STT_VENDOR = path.join(
  'dist',
  'video-v-srt',
  'vendor',
  'whisper',
);

function makeWav(samples, overrides = {}) {
  const channels = overrides.channels ?? 1;
  const sampleRate = overrides.sampleRate ?? SAMPLE_RATE;
  const bits = overrides.bitsPerSample ?? 16;
  const format = overrides.audioFormat ?? 1;
  const dataBytes = samples.length * 2;
  const bytes = Buffer.alloc(44 + dataBytes);
  bytes.write('RIFF', 0, 'ascii');
  bytes.writeUInt32LE(36 + dataBytes, 4);
  bytes.write('WAVE', 8, 'ascii');
  bytes.write('fmt ', 12, 'ascii');
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(format, 20);
  bytes.writeUInt16LE(channels, 22);
  bytes.writeUInt32LE(sampleRate, 24);
  bytes.writeUInt32LE(sampleRate * channels * (bits / 8), 28);
  bytes.writeUInt16LE(channels * (bits / 8), 32);
  bytes.writeUInt16LE(bits, 34);
  bytes.write('data', 36, 'ascii');
  bytes.writeUInt32LE(dataBytes, 40);
  samples.forEach((sample, index) => {
    bytes.writeInt16LE(sample, 44 + index * 2);
  });
  return new Uint8Array(bytes);
}

test('video-to-SRT limits per file: supported containers, 200 MiB, 10 minutes', () => {
  assert.equal(MAX_INPUT_BYTES, 200 * 1024 * 1024);
  assert.equal(MAX_DURATION_SECONDS, 600);
  assert.equal(EXTRACT_LIMIT_SECONDS, 601);
  assert.equal(SAMPLE_RATE, 16000);
  assert.deepEqual(STAGE_KEYS, ['check', 'audio', 'model', 'speech', 'srt']);

  for (const name of ['clip.mp4', 'clip.MOV', 'a.webm', 'a.mkv', 'a.avi']) {
    assert.equal(isSupportedVideoName(name), true, name);
    assert.equal(validateVideoFile({ name, size: 1024 }), null, name);
  }
  assert.equal(fileExtension('CLIP.MoV'), 'mov');
  assert.equal(validateVideoFile({ name: 'clip.m4v', size: 10 }), 'format');
  assert.equal(validateVideoFile({ name: 'clip.mp4', size: 0 }), 'empty');
  assert.equal(
    validateVideoFile({ name: 'clip.mp4', size: MAX_INPUT_BYTES }),
    null,
  );
  assert.equal(
    validateVideoFile({ name: 'clip.mp4', size: MAX_INPUT_BYTES + 1 }),
    'size',
  );
  // Device-scaled limits are passed explicitly by the browser app.
  assert.equal(
    validateVideoFile(
      { name: 'podcast.mp3', size: 320 * 1024 * 1024 },
      { maxBytes: 512 * 1024 * 1024 },
    ),
    null,
  );
  assert.equal(
    validateVideoFile(
      { name: 'podcast.mp3', size: 513 * 1024 * 1024 },
      { maxBytes: 512 * 1024 * 1024 },
    ),
    'size',
  );
  assert.equal(exceedsDurationLimit(3600, 3600), false);
  assert.equal(exceedsDurationLimit(3600.06, 3600), true);
  assert.equal(validateAudioDuration(3600, 3600), null);
});

test('speech language is explicit and maps to Whisper names', () => {
  assert.deepEqual(languageOption('ru'), { code: 'ru', whisper: 'russian' });
  assert.deepEqual(languageOption('EN'), { code: 'en', whisper: 'english' });
  assert.equal(languageOption('de'), null);
  assert.equal(languageName('ru', 'ru'), 'Русский');
  assert.equal(languageName('en', 'en'), 'English');
  assert.equal(formatDuration(59.6), '1:00');
});

test('FFmpeg extraction is mono 16 kHz PCM WAV with a ten-minute guard', () => {
  const args = buildExtractArgs('input-1.mov', 'audio-1.wav');
  const valueOf = (flag) => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : null;
  };

  assert.equal(args.at(-1), 'audio-1.wav');
  assert.equal(args[args.indexOf('-i') + 1], 'input-1.mov');
  assert.equal(valueOf('-map'), '0:a:0?');
  assert.equal(valueOf('-ac'), '1');
  assert.equal(valueOf('-ar'), '16000');
  assert.equal(valueOf('-c:a'), 'pcm_s16le');
  assert.equal(valueOf('-t'), '601');
  assert.equal(valueOf('-f'), 'wav');
  assert.ok(args.includes('-vn'));
  assert.ok(args.includes('-sn'));
  assert.ok(args.includes('-dn'));
  assert.ok(args.indexOf('-vn') > args.indexOf('-i'));
});

test('WAV parser accepts exactly the requested format and normalizes samples', () => {
  const wav = makeWav([0, 16384, -16384, 32767, -32768]);
  const samples = parseMono16kWav(wav);
  assert.equal(samples.length, 5);
  assert.ok(Math.abs(samples[0] - 0) < 1e-9);
  assert.ok(Math.abs(samples[1] - 0.5) < 1e-9);
  assert.ok(Math.abs(samples[2] + 0.5) < 1e-9);
  assert.ok(Math.abs(samples[3] - 32767 / 32768) < 1e-9);
  assert.ok(Math.abs(samples[4] + 1) < 1e-9);
  assert.equal(audioDurationSeconds(samples.length), 5 / SAMPLE_RATE);

  assert.throws(() => parseMono16kWav(new Uint8Array(10)), /audio/);
  assert.throws(
    () => parseMono16kWav(makeWav([1, 2], { channels: 2 })),
    /audio/,
  );
  assert.throws(
    () => parseMono16kWav(makeWav([1, 2], { sampleRate: 44100 })),
    /audio/,
  );
  assert.throws(
    () => parseMono16kWav(makeWav([1, 2], { bitsPerSample: 8 })),
    /audio/,
  );
  assert.throws(() => parseMono16kWav(makeWav([])), /no-audio/);
});

test('duration guard rejects clips above ten minutes with a small rounding tolerance', () => {
  assert.equal(validateAudioDuration(0), 'no-audio');
  assert.equal(validateAudioDuration(Number.NaN), 'no-audio');
  assert.equal(validateAudioDuration(1), null);
  assert.equal(validateAudioDuration(600), null);
  assert.equal(
    validateAudioDuration(600 + DURATION_TOLERANCE_SECONDS),
    null,
  );
  assert.equal(
    validateAudioDuration(600 + DURATION_TOLERANCE_SECONDS + 0.001),
    'too-long',
  );
  assert.equal(validateAudioDuration(601), 'too-long');
});

test('subtitle edits require text and ordered timestamps inside the clip', () => {
  const draft = { start: '00:01:02,500', end: '00:01:03,100', text: ' Новый текст ' };
  assert.deepEqual(readCueEdit(draft, 63.1), { start: 62.5, end: 63.1, text: 'Новый текст' });
  assert.equal(readCueEdit(draft, 63), null);
  assert.equal(readCueEdit({ ...draft, start: draft.end }, 64), null);
  assert.equal(readCueEdit({ ...draft, end: 'unfinished' }, 64), null);
  assert.equal(readCueEdit({ ...draft, text: ' ' }, 64), null);
});

test('container duration is read from the FFmpeg input banner', () => {
  assert.equal(
    parseFfmpegDuration([
      "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'input.mp4':",
      '  Duration: 00:00:08.02, start: 0.000000, bitrate: 48 kb/s',
      '  Stream #0:0: Video: h264',
    ]),
    8.02,
  );
  assert.equal(
    parseFfmpegDuration(['  Duration: 00:02:14.09, start: 0.000000']),
    134.09,
  );
  assert.equal(
    parseFfmpegDuration(['  Duration: 01:00:00.00, start: 0.000000']),
    3600,
  );
  assert.equal(parseFfmpegDuration(['  Duration: N/A, start: 0.000000']), null);
  assert.equal(parseFfmpegDuration([]), null);
  assert.equal(parseFfmpegDuration(undefined), null);

  assert.equal(exceedsDurationLimit(8.02), false);
  assert.equal(exceedsDurationLimit(600.05), false);
  assert.equal(exceedsDurationLimit(600.051), true);
  assert.equal(exceedsDurationLimit(134.09), false);
  assert.equal(exceedsDurationLimit(null), false);
  assert.equal(exceedsDurationLimit(Number.NaN), false);
});

test('cue cleanup keeps only real model timestamps and merges overlap duplicates', () => {
  const cues = normalizeCues(
    [
      { timestamp: [5.2, 7.8], text: '  вторая   реплика ' },
      { timestamp: [-1, 0.5], text: 'ранняя' },
      { timestamp: [0, 1.2], text: 'первая' },
      { timestamp: [1.2, 2.4], text: 'первая' },
      { timestamp: [3, 3], text: 'нулевая длина' },
      { timestamp: [3, 4], text: '   ' },
      { timestamp: null, text: 'без времени' },
    ],
    6,
  );

  assert.deepEqual(cues, [
    { start: 0, end: 0.5, text: 'ранняя' },
    { start: 0, end: 2.4, text: 'первая' },
    { start: 5.2, end: 6, text: 'вторая реплика' },
  ]);
  // The last cue is clamped to the true audio duration, not extended.
  assert.equal(cues.at(-1).end, 6);
});

test('normalizeCues does not invent segments when Whisper returns none', () => {
  assert.deepEqual(normalizeCues([], 10), []);
  assert.deepEqual(normalizeCues(undefined, 10), []);
  assert.deepEqual(
    normalizeCues([{ timestamp: [1, 2], text: '' }], 10),
    [],
  );
});
test('missing Whisper timestamps retain plain text without fabricating timed cues', () => {
  const partial = speechWindowResult({ text: 'First second', chunks: [{ text: 'First', timestamp: [0, 1] }, { text: 'second', timestamp: [1, null] }] }, 3);
  assert.equal(partial.text, 'First second'); assert.equal(partial.timingIncomplete, true);
  assert.deepEqual(partial.cues, [{ start: 0, end: 1, text: 'First' }]);
  assert.deepEqual(speechWindowResult({ text: 'plain model text', chunks: [] }, 3), { text: 'plain model text', cues: [], timingIncomplete: true });
  for (const timestamp of [[null, 2], [0, null], ['', 2], [' ', 2], ['1', '2']]) {
    assert.deepEqual(normalizeCues([{ text: 'Words', timestamp }], 3), []);
    assert.equal(speechWindowResult({ chunks: [{ text: 'Words', timestamp }] }, 3).timingIncomplete, true);
  }
  assert.deepEqual(speechWindowResult({ text: '(music)', chunks: [] }, 3), { text: '', cues: [], timingIncomplete: false });
  assert.deepEqual(speechWindowResult({ text: 'Спасибо за просмотр!', chunks: [{ text: 'Спасибо за просмотр!', timestamp: [0, null] }] }, 3), { text: '', cues: [], timingIncomplete: false });
});
test('pathological speech output is flagged without silently rewriting it', () => {
  assert.deepEqual(transcriptQualityWarnings('Normal words. Обычная речь 123.'), []);
  assert.deepEqual(transcriptQualityWarnings('Text ' + '篇'.repeat(20)), ['repetition', 'unexpected-script']);
  assert.deepEqual(transcriptQualityWarnings('a'.repeat(13)), ['repetition']);
});

test('model loops are removed from TXT and timed cues without losing words or changing times', () => {
  const loop = '篇'.repeat(217);
  const speech = cleanSpeechResult({
    text: `До${loop}после`,
    cues: [
      { start: 0, end: 1, text: loop },
      { start: 1, end: 3, text: `До${loop}после` },
    ],
  });
  assert.equal(speech.text, 'До после');
  assert.deepEqual(speech.cues, [{ start: 1, end: 3, text: 'До после' }]);
  assert.deepEqual(speech.qualityWarnings, ['removed-loop']);
  assert.equal(cleanSpeechResult({ text: loop, cues: [] }).text, '');
  const keep = '東京 ' + 'а'.repeat(15) + ' ' + '篇'.repeat(12);
  assert.equal(cleanSpeechResult({ text: keep, cues: [] }).text, keep);
});

test('repeated whole words and phrases are detected and collapsed in model output', () => {
  assert.deepEqual(transcriptQualityWarnings('из-за '.repeat(132)), ['phrase-repetition']);
  assert.deepEqual(transcriptQualityWarnings('to be able '.repeat(144)), ['phrase-repetition']);
  assert.deepEqual(transcriptQualityWarnings('Нет, нет, нет.'), []);
  const ru = cleanSpeechResult({
    text: 'из-за '.repeat(132),
    cues: [{ start: 0, end: 2, text: 'из-за '.repeat(132) }],
  });
  assert.equal(ru.text, 'из-за');
  assert.deepEqual(ru.cues, [{ start: 0, end: 2, text: 'из-за' }]);
  assert.deepEqual(ru.qualityWarnings, ['removed-loop']);
  const en = cleanSpeechResult({ text: 'to be able '.repeat(144), cues: [] });
  assert.equal(en.text, 'to be able');
  const natural = cleanSpeechResult({ text: 'Нет, нет, нет.', cues: [] });
  assert.equal(natural.text, 'Нет, нет, нет.');
  assert.deepEqual(natural.qualityWarnings, []);
  const four = cleanSpeechResult({ text: 'да '.repeat(4).trim(), cues: [] });
  assert.equal(four.text, 'да '.repeat(4).trim());
  assert.deepEqual(four.qualityWarnings, ['phrase-repetition']);
  const cues = Array.from({ length: 10 }, (_, index) => ({ start: index, end: index + 1, text: 'да' }));
  const collapsed = cleanSpeechResult({ text: 'да', cues });
  assert.equal(collapsed.cues.length, 1);
  assert.deepEqual(collapsed.cues[0], { start: 0, end: 10, text: 'да' });
  assert.deepEqual(collapsed.qualityWarnings, ['removed-loop']);
});

test('sound annotations and known hallucinations never become subtitles', () => {
  for (const text of [
    '[BLANK_AUDIO]',
    '(music)',
    '[вырная музыка]',
    'СМЕХ',
    'Смех в зале.',
    '(water running)',
    '(applause)',
    '...',
    '   ',
  ]) {
    assert.equal(isNonSpeechCue(text), true, text);
  }

  for (const text of [
    'Продолжение следует.',
    'Спасибо за просмотр!',
    'Подписывайтесь на канал',
    'Субтитры сделал @someone',
    'Thank you for watching.',
    'Subtitles by the Amara community',
  ]) {
    assert.equal(isLikelyHallucination(text), true, text);
  }

  // A parenthetical word inside real speech is not an annotation, and a
  // quoted phrase inside a longer sentence is not a hallucination.
  assert.equal(isNonSpeechCue('(смеясь) он сказал'), false);
  assert.equal(isNonSpeechCue('Он ответил: «Продолжение следует».'), false);
  assert.equal(
    isLikelyHallucination('Он сказал: спасибо за просмотр'),
    false,
  );
});

test('normalizeCues drops filtered cues and merges adjacent repeats', () => {
  const cues = normalizeCues(
    [
      { timestamp: [0, 1], text: '[BLANK_AUDIO]' },
      { timestamp: [1, 2], text: 'Привет' },
      { timestamp: [2.1, 3], text: 'Привет' },
      { timestamp: [3, 4], text: '(music)' },
      { timestamp: [4, 5], text: 'Продолжение следует.' },
      { timestamp: [5, 6], text: 'Пока' },
    ],
    6,
  );

  assert.deepEqual(cues, [
    { start: 1, end: 3, text: 'Привет' },
    { start: 5, end: 6, text: 'Пока' },
  ]);
});

test('SRT wraps long cues without changing times or dropping words', () => {
  const long =
    'Это очень длинная реплика которая должна переноситься на несколько строк';
  const srt = formatSrt([
    { start: 0, end: 2.5, text: long },
    { start: 2.5, end: 4, text: 'Коротко' },
  ]);

  assert.match(srt, /^1\r?\n00:00:00,000 --> 00:00:02,500\r?\n/);
  assert.match(srt, /2\r?\n00:00:02,500 --> 00:00:04,000\r?\nКоротко/);

  const textLines = srt
    .split(/\r?\n/)
    .filter(
      (line) =>
        line &&
        !line.includes('-->') &&
        !/^\d+$/.test(line) &&
        line !== 'Коротко',
    );
  assert.equal(textLines.length > 1, true);
  for (const line of textLines) {
    assert.equal(line.length <= SUBTITLE_MAX_CHARS, true, line);
  }
  assert.equal(textLines.join(' '), long);
});

test('wrapCueText keeps an oversized word intact and returns no empty line', () => {
  assert.deepEqual(wrapCueText('   '), []);
  assert.deepEqual(wrapCueText('коротко', 42), ['коротко']);
  const word = 'а'.repeat(60);
  assert.deepEqual(wrapCueText(`до ${word} после`, 20), [
    'до',
    word,
    'после',
  ]);
});

test('audio level lift raises quiet speech without clipping or touching loud audio', () => {
  const quiet = new Float32Array(1600).fill(0.01);
  const lifted = normalizeAudioLevel(quiet);
  assert.equal(lifted instanceof Float32Array, true);
  assert.equal(lifted[0] > quiet[0], true);
  assert.equal(lifted[0] <= 0.98, true);

  const loud = new Float32Array(1600).fill(0.9);
  assert.equal(normalizeAudioLevel(loud), loud);

  const silent = new Float32Array(1600);
  assert.equal(normalizeAudioLevel(silent), silent);
});

test('speech windows find phrases between pauses and ignore pure silence', () => {
  const seconds = 3;
  const samples = new Float32Array(SAMPLE_RATE * seconds);
  for (let i = SAMPLE_RATE; i < SAMPLE_RATE * 2; i += 1) {
    samples[i] = Math.sin((i / SAMPLE_RATE) * 2 * Math.PI * 440) * 0.3;
  }

  const windows = detectSpeechWindows(samples);
  assert.equal(windows.length, 1);
  assert.equal(windows[0].start < 1, true);
  assert.equal(windows[0].end > 2, true);

  assert.deepEqual(detectSpeechWindows(new Float32Array(SAMPLE_RATE * 2)), []);
  assert.deepEqual(detectSpeechWindows(new Float32Array(0)), []);

  const continuous = new Float32Array(SAMPLE_RATE * 2).fill(0.2);
  assert.deepEqual(detectSpeechWindows(continuous), [
    { start: 0, end: 2 },
  ]);
});

test('speech chunks stay under the model context and keep sample offsets', () => {
  const samples = new Float32Array(SAMPLE_RATE * 3).fill(0.1);
  samples.fill(0, 0, SAMPLE_RATE);
  samples.fill(0, SAMPLE_RATE * 2);

  const chunks = buildSpeechChunks(samples, [{ start: 1, end: 2 }]);
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].start, 1);
  assert.equal(chunks[0].end, 2);
  assert.equal(chunks[0].endSample - chunks[0].startSample, SAMPLE_RATE);

  const splitSamples = new Float32Array(SAMPLE_RATE * 5).fill(0.1);
  const split = buildSpeechChunks(
    splitSamples,
    [{ start: 1, end: 5 }],
    { maxChunkSeconds: 2 },
  );
  assert.equal(split.length, 2);
  for (const chunk of split) {
    assert.equal(chunk.end - chunk.start <= 2 + 1e-9, true);
  }
  assert.equal(split[0].start, 1);
  assert.equal(split.at(-1).end, 5);

  // An ordinary pause keeps two model calls apart: merging them was observed
  // to make tiny Whisper omit the second sentence entirely.
  const separated = buildSpeechChunks(
    new Float32Array(SAMPLE_RATE * 4).fill(0.1),
    [
      { start: 0.5, end: 1.2 },
      { start: 2.2, end: 3 },
    ],
  );
  assert.equal(separated.length, 2);
});

test('mergeCues joins the same phrase across two transcription windows', () => {
  const merged = mergeCues(
    [
      { start: 0.2, end: 1.1, text: 'привет мир' },
      { start: 1.1, end: 2, text: 'привет мир' },
      { start: 2, end: 3, text: 'как дела' },
    ],
    3,
  );
  assert.deepEqual(merged, [
    { start: 0.2, end: 2, text: 'привет мир' },
    { start: 2, end: 3, text: 'как дела' },
  ]);
});

test('SRT output is a valid UTF-8 document with millisecond timestamps', () => {
  assert.equal(formatSrt([]), '');
  assert.equal(formatSrtTime(0), '00:00:00,000');
  assert.equal(formatSrtTime(1.2345), '00:00:01,235');
  assert.equal(formatSrtTime(3599.999), '00:59:59,999');
  assert.equal(formatSrtTime(3600), '01:00:00,000');
  assert.equal(formatSrtTime(Number.NaN), '00:00:00,000');

  const srt = formatSrt([
    { start: 0, end: 1.25, text: ' Привет,  мир ' },
    { start: 1.25, end: 2.5, text: 'English line.' },
  ]);
  assert.equal(
    srt,
    '1\n00:00:00,000 --> 00:00:01,250\nПривет, мир\n\n' +
      '2\n00:00:01,250 --> 00:00:02,500\nEnglish line.\n\n',
  );
  assert.equal(srt.endsWith('\n\n'), true);
  assert.equal((srt.match(/-->/g) || []).length, 2);
});

test('download name is safe, language-specific and always .srt', () => {
  assert.equal(outputFileName('My clip.mov', 'en'), 'My-clip-en.srt');
  assert.equal(outputFileName('Мой клип.MP4', 'ru'), 'Мой-клип-ru.srt');
  assert.equal(outputFileName('a/b:c?.mkv', 'ru'), 'a-b-c-ru.srt');
  assert.equal(outputFileName('clip', 'en'), 'clip-en.srt');
  assert.equal(outputFileName('   ', 'en'), 'video-en.srt');
  assert.equal(outputFileName('x'.repeat(200) + '.mp4', 'ru').length <= 79, true);
});

test('FFmpeg and speech failures map to explainable codes', () => {
  assert.equal(
    classifyExtractionFailure(['Output file does not contain any stream']),
    'no-audio',
  );
  assert.equal(
    classifyExtractionFailure(['Invalid data found when processing input']),
    'decode',
  );
  assert.equal(classifyExtractionFailure(['Cannot allocate memory']), 'memory');
  assert.equal(classifyExtractionFailure(['Unknown encoder']), 'audio');

  assert.equal(
    classifySpeechFailure('RangeError: out of memory'),
    'memory',
  );
  assert.equal(classifySpeechFailure('no speech detected'), 'no-speech');
  assert.equal(classifySpeechFailure('timestamps unavailable'), 'no-speech');
  assert.equal(classifySpeechFailure('inference timed out'), 'timeout');
  assert.equal(
    classifySpeechFailure('Unable to load local model wasm'),
    'model',
  );
  assert.equal(classifySpeechFailure('odd failure'), 'speech');
});

test('the local runtime, model and licenses are real files with matching hashes', () => {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  const manifest = JSON.parse(
    fs.readFileSync(path.join(STT_VENDOR, 'manifest.json'), 'utf8'),
  );

  assert.equal(pkg.devDependencies['@huggingface/transformers'], '3.7.5');
  assert.equal(manifest.packages['@huggingface/transformers'].version, '3.7.5');
  assert.equal(
    manifest.packages['onnxruntime-web'].version,
    '1.22.0-dev.20250409-89f8206ba4',
  );
  assert.equal(manifest.packages['@huggingface/transformers'].license, 'Apache-2.0');
  assert.equal(manifest.packages['onnxruntime-web'].license, 'MIT');
  assert.equal(manifest.model.id, MODEL.id);
  assert.equal(manifest.model.revision, MODEL.revision);
  assert.equal(manifest.model.license, 'MIT');
  assert.equal(manifest.runtime.sameOriginOnly, true);
  assert.equal(manifest.runtime.lazyLoad, true);
  assert.equal(manifest.runtime.onnxNumThreads, 1);
  assert.equal(manifest.runtime.crossOriginIsolationRequired, false);

  const expected = new Map(
    [...RUNTIME_FILES, ...MODEL_FILES].map((file) => [file.path, file]),
  );
  const seen = new Set();
  let total = 0;
  for (const file of manifest.files) {
    const target = path.join(STT_VENDOR, file.path);
    assert.ok(fs.existsSync(target), file.path);
    const bytes = fs.readFileSync(target);
    assert.equal(bytes.length, file.bytes, file.path);
    assert.equal(
      crypto.createHash('sha256').update(bytes).digest('hex'),
      file.sha256,
      file.path,
    );
    total += bytes.length;
    seen.add(file.path);
    if (expected.has(file.path)) {
      assert.equal(file.sha256, expected.get(file.path).sha256, file.path);
    }
  }

  for (const file of MODEL_FILES) {
    assert.ok(
      seen.has(`models/${MODEL.id}/${file.path}`),
      `model file ${file.path}`,
    );
  }
  assert.ok(seen.has('transformers.min.js'));
  assert.ok(!seen.has('transformers.web.min.js'));
  const runtimeBundle = fs.readFileSync(
    path.join(STT_VENDOR, 'transformers.min.js'),
    'utf8',
  );
  assert.doesNotMatch(
    runtimeBundle,
    /from\s*["']onnxruntime-common["']/,
    'the worker bundle must not import bare onnxruntime-common',
  );
  assert.ok(seen.has('ort-wasm-simd-threaded.jsep.wasm'));
  assert.ok(seen.has('ort-wasm-simd-threaded.jsep.mjs'));
  assert.ok(seen.has('LICENSE-APACHE-2.0.txt'));
  assert.ok(seen.has('LICENSE-MIT-ONNXRUNTIME.txt'));
  assert.ok(seen.has('LICENSE-MIT-OPENAI-WHISPER.txt'));
  assert.ok(total > 65_000_000, 'the real model and WASM assets must be present');

  assert.ok(
    fs.statSync(path.join(STT_VENDOR, 'ort-wasm-simd-threaded.jsep.wasm')).size >
      20_000_000,
  );
  assert.ok(
    fs.statSync(
      path.join(
        STT_VENDOR,
        'models',
        MODEL.id,
        'onnx',
        'encoder_model_quantized.onnx',
      ),
    ).size > 20_000_000,
  );
  assert.ok(
    fs.statSync(
      path.join(
        STT_VENDOR,
        'models',
        MODEL.id,
        'onnx',
        'decoder_model_merged_quantized.onnx',
      ),
    ).size > 50_000_000,
  );
  assert.ok(!fs.existsSync(path.join(STT_VENDOR, 'models', 'onnx-community', 'whisper-tiny')));
});

test('notices name the model, licenses, sources and reproduction command', () => {
  const notice = fs.readFileSync(path.join(STT_VENDOR, 'NOTICE.txt'), 'utf8');
  const readme = fs.readFileSync(path.join(STT_VENDOR, 'README.txt'), 'utf8');
  const manifest = JSON.parse(
    fs.readFileSync(path.join(STT_VENDOR, 'manifest.json'), 'utf8'),
  );
  const apache = fs.readFileSync(
    path.join(STT_VENDOR, 'LICENSE-APACHE-2.0.txt'),
    'utf8',
  );
  const onnx = fs.readFileSync(
    path.join(STT_VENDOR, 'LICENSE-MIT-ONNXRUNTIME.txt'),
    'utf8',
  );
  const whisper = fs.readFileSync(
    path.join(STT_VENDOR, 'LICENSE-MIT-OPENAI-WHISPER.txt'),
    'utf8',
  );

  assert.match(notice, /@huggingface\/transformers 3\.7\.5/);
  assert.match(notice, /Apache-2\.0/);
  assert.match(notice, /ONNX Runtime Web/);
  assert.match(notice, /MIT/);
  assert.match(notice, /Whisper base/);
  assert.equal(MODEL.id, 'onnx-community/whisper-base');
  assert.match(notice, new RegExp(MODEL.revision));
  assert.match(notice, /FFmpeg\.wasm/);
  assert.match(notice, /numThreads = 1/);
  assert.match(notice, /COOP\/COEP/);
  assert.match(readme, /npm run vendor:stt/);
  assert.match(readme, /same origin/i);
  assert.match(readme, /allowRemoteModels = false/);
  assert.match(readme, /No cross-origin isolation/i);
  assert.match(readme, /timestamps/i);
  assert.match(apache, /Apache License/);
  assert.match(onnx, /Copyright \(c\) Microsoft/);
  assert.match(whisper, /Copyright \(c\) 2022 OpenAI/);
  assert.equal(manifest.files.length, 15);
  assert.equal(manifest.files.filter((f) => f.kind === 'model').length, 9);
});

test('browser code loads runtime, worker and model lazily from the same origin', () => {
  const app = fs.readFileSync('dist/video-v-srt/app.js', 'utf8');
  const worker = fs.readFileSync('dist/video-v-srt/worker.js', 'utf8');
  const html = fs.readFileSync('dist/video-v-srt/index.html', 'utf8');

  for (const source of [app, worker]) {
    assert.doesNotMatch(source, /unpkg\.com|cdn\.jsdelivr|cdnjs|huggingface\.co/);
  }

  const engine = fs.readFileSync('dist/shared/ffmpeg-engine.js', 'utf8');
  assert.match(app, /loadFFmpeg/);
  assert.match(engine, /konvertirovat-video\/vendor\/ffmpeg\/index\.js/);
  assert.match(engine, /konvertirovat-video\/vendor\/core\/ffmpeg-core\.wasm/);
  assert.match(engine, /await import\(FFMPEG_MODULE_URL\)/);
  assert.match(app, /new Worker\(WORKER_URL/);
  assert.match(app, /buildExtractArgs/);
  assert.match(app, /parseMono16kWav/);
  assert.match(app, /parseFfmpegDuration/);
  assert.match(app, /exceedsDurationLimit\(state\.inputDuration/);

  assert.match(worker, /env\.allowRemoteModels = false/);
  assert.match(worker, /env\.allowLocalModels = true/);
  assert.match(worker, /env\.localModelPath = MODEL_ROOT/);
  assert.match(worker, /env\.backends\.onnx\.wasm\.wasmPaths = RUNTIME_DIR/);
  assert.match(worker, /numThreads = 1/);
  assert.match(worker, /return_timestamps: true/);
  assert.match(worker, /no_repeat_ngram_size: 4/);
  assert.match(worker, /chunk_length_s: 30/);
  assert.match(worker, /speechWindowResult/);
  assert.match(worker, /onnx-community\/whisper-base/);
  assert.doesNotMatch(worker, /whisper-tiny/);

  assert.match(html, /src="\.\/app\.js"/);
  assert.match(html, /vendor\/whisper\/NOTICE\.txt/);
  assert.match(html, /vendor\/whisper\/README\.txt/);
  assert.match(html, /name="speechLanguage" value="ru"/);
  assert.match(html, /name="speechLanguage" value="en"/);
});

test('RU and EN pages are reciprocal and reuse the shared implementation', () => {
  const ru = fs.readFileSync('dist/video-v-srt/index.html', 'utf8');
  const en = fs.readFileSync('dist/en/video-to-srt/index.html', 'utf8');

  assert.match(ru, /<html lang="ru"/);
  assert.match(en, /<html lang="en"/);
  assert.match(ru, /href="\.\.\/en\/video-to-srt\/"/);
  assert.match(en, /href="\.\.\/\.\.\/video-v-srt\/"/);
  assert.match(ru, /src="\.\/app\.js"/);
  assert.match(en, /src="\.\.\/\.\.\/video-v-srt\/app\.js"/);
  assert.equal((ru.match(/<h1\b/g) || []).length, 1);
  assert.equal((en.match(/<h1\b/g) || []).length, 1);
  assert.match(ru, /200 МиБ/);
  assert.match(ru, /10 минут/);
  assert.match(en, /200 MiB/);
  assert.match(en, /10 minutes/);
  for (const page of [ru, en]) {
    assert.match(page, /id="fileInput"\s+type="file"\s+multiple/);
    assert.match(page, /id="fileQueue"/);
    assert.match(page, /id="zipBtn"/);
  }
});
