import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SubtitleError,
  decodeSubtitleFile,
  formatTimecode,
  parseSubtitles,
  parseTimestamp,
  serializeSubtitles,
  signedSubtitleShift,
  transformSubtitles,
} from '../dist/shared/subtitles.js';

test('выбор направления даёт правильный знак сдвига', () => {
  assert.equal(signedSubtitleShift('1,5', 'earlier'), -1.5);
  assert.equal(signedSubtitleShift('1.5', 'later'), 1.5);
  assert.equal(signedSubtitleShift('0', 'earlier'), 0);
  assert.ok(Number.isNaN(signedSubtitleShift('-1.5', 'earlier')));
  assert.ok(Number.isNaN(signedSubtitleShift('', 'later')));
});

const SRT = '\uFEFF1\r\n00:00:01,000 --> 00:00:03,500\r\nПривет, мир!\r\nВторая строка\r\n\r\n2\r\n00:00:04,000 --> 00:00:06,000\r\nВторая реплика\r\n';

test('импорт кириллицы из UTF-8, UTF-16 с BOM и Windows-1251', () => {
  const text = '1\r\n00:00:00,000 --> 00:00:02,000\r\nПривет\r\n';
  const withBom = Buffer.from(`\uFEFF${text}`, 'utf16le');
  const legacy = Buffer.concat([
    Buffer.from('1\r\n00:00:00,000 --> 00:00:02,000\r\n'),
    Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]),
    Buffer.from('\r\n'),
  ]);
  for (const bytes of [Buffer.from(text), withBom, Buffer.from(withBom).swap16(), legacy]) {
    assert.equal(decodeSubtitleFile(bytes), text);
    assert.equal(parseSubtitles(decodeSubtitleFile(bytes)).cues[0].text, 'Привет');
  }
});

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

test('VTT keeps metadata in order and shifts word timestamps when trimming cues', () => {
  const source = [
    'WEBVTT', 'STYLE\n::cue(.green) {color:lime;}', 'REGION\nid:bottom\nwidth:80%',
    'intro\n00:00:00.000 --> 00:00:01.000\nFirst',
    'NOTE review this line',
    'song\n00:00:02.000 --> 00:00:06.000 region:bottom\nOne <00:02.750>two <00:00:04.000>three',
    'NOTE end',
  ].join('\n\n') + '\n';
  const parsed = parseSubtitles(source);
  assert.equal(serializeSubtitles(parsed), source);
  const { cues } = transformSubtitles(parsed.cues, { mode: 'shift', shiftSeconds: -3 });
  assert.equal(cues.length, 1);
  assert.equal(cues[0].text, 'One two <00:00:01.000>three');
  const output = serializeSubtitles({ ...parsed, cues });
  assert.equal(output, source.replace('intro\n00:00:00.000 --> 00:00:01.000\nFirst\n\n', '')
    .replace('00:00:02.000 --> 00:00:06.000', '00:00:00.000 --> 00:00:03.000')
    .replace('<00:02.750>', '').replace('<00:00:04.000>', '<00:00:01.000>'));
  assert.doesNotMatch(serializeSubtitles(parsed, 'srt'), /STYLE|REGION|NOTE/);
});

test('two-point correction cannot round a short cue to zero duration', () => {
  const parsed = parseSubtitles('1\n00:00:00,000 --> 00:00:00,001\nA\n\n2\n00:00:10,000 --> 00:00:10,001\nB');
  const { cues } = transformSubtitles(parsed.cues, { mode: 'twoPoint', anchors: [
    { index: 0, targetMs: 0 }, { index: 1, targetMs: 1000 },
  ] });
  assert.deepEqual(cues.map(({ startMs, endMs }) => [startMs, endMs]), [[0, 1], [1000, 1001]]);
  assert.equal(parseSubtitles(serializeSubtitles({ ...parsed, cues })).cues.length, 2);
});

test('missing cue separators cannot hide timestamps in headers or translated dialogue', () => {
  const line = '00:00:01.000 --> 00:00:02.000\nHello';
  for (const input of ['WEBVTT\n' + line, line + '\n2\n' + line]) {
    assert.throws(() => parseSubtitles(input), { code: 'timing' });
  }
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
