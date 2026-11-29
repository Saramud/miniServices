import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SubtitleError,
  formatTimecode,
  parseSubtitles,
  parseTimestamp,
  serializeSubtitles,
  transformSubtitles,
} from '../dist/shared/subtitles.js';

const SRT = '\uFEFF1\r\n00:00:01,000 --> 00:00:03,500\r\nПривет, мир!\r\nВторая строка\r\n\r\n2\r\n00:00:04,000 --> 00:00:06,000\r\nВторая реплика\r\n';

test('SRT: BOM, CRLF, кириллица и многострочный текст', () => {
  const parsed = parseSubtitles(SRT);
  assert.equal(parsed.format, 'srt');
  assert.equal(parsed.cues.length, 2);
  assert.equal(parsed.cues[0].startMs, 1000);
  assert.equal(parsed.cues[0].endMs, 3500);
  assert.equal(parsed.cues[0].textLines.length, 2);
  assert.equal(parsed.cues[0].text, 'Привет, мир!\nВторая строка');
  assert.equal(parsed.cues[1].text, 'Вторая реплика');
});

test('постоянный сдвиг применяется к началам и концам', () => {
  const parsed = parseSubtitles(SRT);
  const shifted = transformSubtitles(parsed.cues, {
    mode: 'shift',
    shiftSeconds: 2.25,
  });

  assert.equal(shifted.excludedCount, 0);
  assert.equal(shifted.cues[0].startMs, 3250);
  assert.equal(shifted.cues[0].endMs, 5750);
  assert.equal(shifted.cues[1].startMs, 6250);
});

test('отрицательное начало обрезается до нуля, неположительный конец исключает реплику', () => {
  const parsed = parseSubtitles(SRT);
  const shifted = transformSubtitles(parsed.cues, {
    mode: 'shift',
    shiftSeconds: -5,
  });

  assert.equal(shifted.excludedCount, 1);
  assert.equal(shifted.processedCount, 1);
  assert.equal(shifted.cues[0].startMs, 0);
  assert.equal(shifted.cues[0].endMs, 1000);
});

test('выравнивание по двум точкам убирает растущее расхождение', () => {
  const parsed = parseSubtitles(SRT);
  const aligned = transformSubtitles(parsed.cues, {
    mode: 'twoPoint',
    anchors: [
      { index: 0, targetMs: 2000 },
      { index: 1, targetMs: 10_000 },
    ],
  });

  // source starts are 1000 and 4000; rate = 8000 / 3000.
  assert.equal(aligned.cues[0].startMs, 2000);
  assert.equal(aligned.cues[1].startMs, 10_000);
  assert.ok(aligned.rate > 2.66 && aligned.rate < 2.67);
});

test('две точки требуют две разные реплики и возрастающие цели', () => {
  const parsed = parseSubtitles(SRT);
  assert.throws(
    () =>
      transformSubtitles(parsed.cues, {
        mode: 'twoPoint',
        anchors: [
          { index: 0, targetMs: 2000 },
          { index: 0, targetMs: 3000 },
        ],
      }),
    (error) => error instanceof SubtitleError && error.code === 'anchorDifferent',
  );

  assert.throws(
    () =>
      transformSubtitles(parsed.cues, {
        mode: 'twoPoint',
        anchors: [
          { index: 1, targetMs: 3000 },
          { index: 0, targetMs: 2000 },
        ],
      }),
    (error) => error instanceof SubtitleError && error.code === 'anchorOrder',
  );

  assert.throws(
    () =>
      transformSubtitles(parsed.cues, {
        mode: 'twoPoint',
        anchors: [
          { index: 0, targetMs: 5000 },
          { index: 1, targetMs: 5000 },
        ],
      }),
    (error) =>
      error instanceof SubtitleError && error.code === 'anchorTargetOrder',
  );
});

test('VTT сохраняет заголовок, идентификатор и настройки позиции', () => {
  const vtt = [
    'WEBVTT — пример',
    '',
    'cue-1',
    '00:00:01.000 --> 00:00:03.000 align:start position:10%',
    'Первая строка',
    'Вторая строка',
    '',
    'cue-2',
    '00:00:04.000 --> 00:00:05.000',
    'Вторая реплика',
    '',
  ].join('\r\n');

  const parsed = parseSubtitles(vtt, { format: 'vtt' });
  assert.equal(parsed.format, 'vtt');
  assert.equal(parsed.header, 'WEBVTT — пример');
  assert.equal(parsed.cues[0].id, 'cue-1');
  assert.equal(parsed.cues[0].settings, 'align:start position:10%');

  const shifted = transformSubtitles(parsed.cues, {
    mode: 'shift',
    shiftSeconds: 1,
  });
  const output = serializeSubtitles(
    { format: 'vtt', header: parsed.header, cues: shifted.cues },
    'vtt',
  );

  assert.match(output, /^WEBVTT — пример\n\ncue-1\n/);
  assert.match(output, /00:00:02\.000 --> 00:00:04\.000 align:start position:10%/);
  assert.match(output, /Первая строка\nВторая строка/);
  assert.match(output, /\ncue-2\n00:00:05\.000 --> 00:00:06\.000\n/);
});

test('SRT-экспорт даёт последовательные номера, запятую и весь текст', () => {
  const parsed = parseSubtitles(SRT);
  const shifted = transformSubtitles(parsed.cues, {
    mode: 'shift',
    shiftSeconds: 1,
  });
  const output = serializeSubtitles(
    { format: 'srt', cues: shifted.cues },
    'srt',
  );

  assert.match(output, /^1\n00:00:02,000 --> 00:00:04,500\n/);
  assert.match(output, /Привет, мир!\nВторая строка/);
  assert.match(output, /\n2\n00:00:05,000 --> 00:00:07,000\n/);
});

test('время выводится с точностью до миллисекунд и отрицательные значения обрезаются', () => {
  assert.equal(formatTimecode(3_723_456, 'srt'), '01:02:03,456');
  assert.equal(formatTimecode(3_723_456, 'vtt'), '01:02:03.456');
  assert.equal(formatTimecode(-20, 'vtt'), '00:00:00.000');
  assert.equal(parseTimestamp('01:02:03,456'), 3_723_456);
  assert.equal(parseTimestamp('02:03.456'), 123_456);
});

test('неверный таймкод сообщает номер строки', () => {
  assert.throws(
    () => parseSubtitles('1\n00:00:01 --> 00:00:02\nТекст'),
    (error) =>
      error instanceof SubtitleError &&
      error.code === 'timing' &&
      error.line === 2,
  );
});
