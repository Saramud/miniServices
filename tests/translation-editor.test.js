import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSubtitles } from '../dist/shared/subtitles.js';
import { subtitleEditorExport, validCueText, cueReadingWarning, cueReadingIssues, cueTranslationIssues, splitCueTextInHalf, splitSubtitleCue } from '../dist/shared/translation-editor.js';
import { AIAdapter } from '../dist/shared/ai-adapter.js';
const source = '\uFEFFWEBVTT sample\r\n\r\na\r\n00:00:01.234 --> 00:00:02.567 align:start position:20%\r\n<b>Hello &amp; world</b>\r\nSecond line\r\n\r\nb\r\n00:00:03.000 --> 00:00:04.000\r\nNext\r\n\r\nc\r\n00:00:04.000 --> 00:00:05.000\r\n';
test('manual/partial subtitle export retains timing, IDs, header, settings and empty cues', () => {
  const parsed = parseSubtitles(source), edits = new Map([[0, '<b>Привет</b>\nСтрока']]);
  const output = subtitleEditorExport(parsed, edits, 'vtt'); assert.equal(output.partial, true);
  const result = parseSubtitles(output.text);
  assert.deepEqual(result.cues.map(({ id, startMs, endMs, settings }) => [id, startMs, endMs, settings]), parsed.cues.map(({ id, startMs, endMs, settings }) => [id, startMs, endMs, settings]));
  assert.equal(result.header, parsed.header); assert.match(result.cues[1].text, /NOT TRANSLATED/); assert.equal(result.cues[2].text, '');
  assert.equal(subtitleEditorExport(parsed, new Map(), 'srt').partial, false);
});
test('translation sends each cue as one sentence, protects markup and stops on empty output', async () => {
  const received = [], completed = [], parsed = parseSubtitles(source); let destroyed = 0;
  const adapter = new AIAdapter({ Translator: { create: () => ({ translate: async (text) => { received.push(text); return text === 'Next' ? '' : text.replaceAll('Hello', 'перевод').replaceAll('world', 'перевод').replaceAll('Second line', 'перевод'); }, destroy: () => destroyed++ }) } });
  await assert.rejects(adapter.translateSubtitleCues(parsed, { sourceLanguage: 'en', targetLanguage: 'ru', onCue: (index, cue) => completed.push([index, cue]) }), /empty-result/);
  assert.equal(completed.length, 1); assert.equal(completed[0][1].startMs, 1234); assert.equal(completed[0][1].text, '<b>Перевод &amp; перевод</b>\nперевод');
  assert.equal(received.length, 2);
  assert.ok(received.every((text) => !text.includes('-->') && !text.includes('<b>') && !text.includes('&amp;') && !text.includes('position:')));
  assert.match(received[0], /Hello.*world.*Second line/);
  assert.equal(destroyed, 1);
});
test('cue translation cancellation retains completed callbacks and destroys the session', async () => {
  const abort = new AbortController(), completed = []; let destroyed = 0;
  const adapter = new AIAdapter({ Translator: { create: () => ({ translate: async (text) => text, destroy: () => destroyed++ }) } });
  await assert.rejects(adapter.translateSubtitleCues(parseSubtitles(source), { sourceLanguage: 'en', targetLanguage: 'ru', signal: abort.signal, onCue: (index) => { completed.push(index); abort.abort(); } }), { name: 'AbortError' });
  assert.deepEqual(completed, [0]); assert.equal(destroyed, 1);
});
test('long translations warn without modifying time', () => {
  assert.equal(cueReadingWarning({ startMs: 1000, endMs: 2000, text: 'Short' }, 'a'.repeat(60)), true);
  assert.equal(cueReadingWarning({ startMs: 1000, endMs: 3000, text: 'Привет, как дела?' }, 'Привет, как дела?'), false);
  assert.ok(cueReadingIssues({ startMs: 0, endMs: 2000, text: 'Hello' }, 'a'.repeat(50)).some((issue) => issue.code === 'cps'));
  assert.ok(cueReadingIssues({ startMs: 0, endMs: 5000, text: 'Hello' }, 'a'.repeat(45)).some((issue) => issue.code === 'lineLength'));
  assert.deepEqual(cueReadingIssues({ startMs: 0, endMs: 5000, text: 'Hello' }, 'one\ntwo\nthree').map((issue) => issue.code), ['lines']);
});
test('translation quality checks flag missing numbers, unchanged text and wrong script', () => {
  const cue = { startMs: 0, endMs: 6000, text: 'Contains 12 pages, costs 250 rubles.' };
  const languages = { sourceLanguage: 'en', targetLanguage: 'ru' };
  assert.equal(cueTranslationIssues(cue, 'Содержит 12 страниц, стоит 250 рублей.', languages).length, 0);
  assert.ok(cueTranslationIssues(cue, 'Содержит 12 страниц.', languages).some((issue) => issue.code === 'numbers'));
  assert.ok(cueTranslationIssues(cue, cue.text, languages).some((issue) => issue.code === 'untranslated'));
  assert.ok(cueTranslationIssues(cue, 'Contains 12 pages, costs 250 rubles.', languages).some((issue) => issue.code === 'untranslated'));
  const russian = { startMs: 0, endMs: 4000, text: 'Привет, как дела?' };
  assert.ok(cueTranslationIssues(russian, 'Привет, как дела?', { sourceLanguage: 'ru', targetLanguage: 'en' }).some((issue) => issue.code === 'untranslated'));
  assert.ok(cueTranslationIssues(russian, 'Hello, how are you?', { sourceLanguage: 'ru', targetLanguage: 'en' }).length === 0);
});

test('cue splitting keeps two words-balanced cues with contiguous timing', () => {
  assert.deepEqual(splitCueTextInHalf('When you finally click the button'), ['When you finally', 'click the button']);
  assert.equal(splitCueTextInHalf('One'), null);
  const cue = { id: '17', startMs: 1000, endMs: 5000, text: 'When you finally click the button', settings: 'align:start' };
  const split = splitSubtitleCue(cue, cue.text);
  assert.ok(split);
  assert.equal(split.first.startMs, 1000);
  assert.equal(split.first.endMs, split.second.startMs);
  assert.equal(split.second.endMs, 5000);
  assert.equal(split.first.id, '17');
  assert.equal(split.second.id, '');
  assert.equal(split.first.settings, 'align:start');
  assert.equal(`${split.first.text} ${split.second.text}`, cue.text);
  assert.equal(splitSubtitleCue({ ...cue, endMs: 1200 }, cue.text), null);
});

test('SRT editor retains original identifiers and rejects cue-breaking blank lines', () => {
  const parsed = parseSubtitles('17\n00:00:01,234 --> 00:00:02,567\nHello\n\n42\n00:00:03,234 --> 00:00:04,567\nWorld\n');
  const edited = subtitleEditorExport(parsed, new Map([[0, 'Привет\nМир']]), 'srt');
  const output = parseSubtitles(edited.text);
  assert.deepEqual(output.cues.map(({ id, startMs, endMs }) => [id, startMs, endMs]), parsed.cues.map(({ id, startMs, endMs }) => [id, startMs, endMs]));
  assert.equal(output.cues[0].text, 'Привет\nМир');
  for (const invalid of ['line\n\nline', '\nline', 'line\n \nline', 'line\r\n\r\nline']) {
    assert.equal(validCueText(invalid), false);
    assert.throws(() => subtitleEditorExport(parsed, new Map([[0, invalid]]), 'srt'), /cue-breaks/);
  }
  assert.equal(validCueText(''), true); assert.equal(validCueText('line\nline'), true);
  assert.equal(parseSubtitles(subtitleEditorExport(parsed, new Map([[0, '']]), 'srt').text).cues.length, 2);
});
