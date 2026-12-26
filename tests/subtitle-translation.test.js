import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareCueTranslation, restoreCueTranslation } from '../dist/shared/subtitle-translation.js';
import { AIAdapter } from '../dist/shared/ai-adapter.js';
import { parseSubtitles } from '../dist/shared/subtitles.js';
import { validCueText } from '../dist/shared/translation-editor.js';

test('cue formatting is masked before translation and restored exactly', () => {
  const source = '<i>Hello &amp; world</i>\nSecond {\\an8}line';
  const prepared = prepareCueTranslation(source);
  assert.equal(prepared.lineCount, 2);
  assert.deepEqual(prepared.tokens.map((token) => token.value), ['<i>', '&amp;', '</i>', '\n', '{\\an8}']);
  assert.ok(!prepared.masked.includes('<i>') && !prepared.masked.includes('&amp;') && !prepared.masked.includes('\n'));
  const echoed = restoreCueTranslation(prepared, prepared.masked);
  assert.equal(echoed, source);
});

test('whole-cue translation keeps tags around the translated sentence and restores line breaks', () => {
  const source = 'Please turn <i>off</i> the light.\nDo <b>not</b> share this link.';
  const prepared = prepareCueTranslation(source);
  assert.equal(prepared.masked, 'Please turn *off* the light. ⟦2⟧ Do *not* share this link.');
  const translated = 'Пожалуйста, выключите *свет*. ⟦2⟧ Do *не* делитесь этой ссылкой.';
  const restored = restoreCueTranslation(prepared, translated);
  assert.equal(restored, 'Пожалуйста, выключите <i>свет</i>.\nDo <b>не</b> делитесь этой ссылкой.');
  assert.equal(validCueText(restored), true);
});

test('sentence capitalization survives inline tags and long lines wrap by words', () => {
  const cased = restoreCueTranslation(
    prepareCueTranslation('<i>Actually</i>, it was a mistake.'),
    '*на самом деле*, это была ошибка.',
  );
  assert.equal(cased, '<i>На самом деле</i>, это была ошибка.');
  const long = restoreCueTranslation(
    prepareCueTranslation('When you finally click the button, the application will automatically save the edited file to your device and show the download link.'),
    'Когда вы наконец нажмёте кнопку, приложение автоматически сохранит отредактированный файл на ваше устройство и покажет ссылку для скачивания.',
  );
  const lines = long.split('\n');
  assert.ok(lines.length >= 3);
  assert.ok(lines.every((line) => line.length > 0 && line.length <= 42), JSON.stringify(lines));
  assert.equal(lines.join(' '), 'Когда вы наконец нажмёте кнопку, приложение автоматически сохранит отредактированный файл на ваше устройство и покажет ссылку для скачивания.');
  assert.equal(restoreCueTranslation(prepareCueTranslation('Short cue.'), 'Короткая реплика.'), 'Короткая реплика.');
});

test('missing markers fall back to balanced markup and proportional line breaks', () => {
  const source = 'The train is not\ngoing to stop here.';
  const prepared = prepareCueTranslation(source);
  const restored = restoreCueTranslation(prepared, 'Поезд здесь не останавливается.');
  assert.equal(restored.split('\n').length, 2);
  assert.ok(restored.split('\n').every(Boolean));

  const wrapped = prepareCueTranslation('Файл <b>нельзя</b> удалять.');
  const fallback = restoreCueTranslation(wrapped, 'File *cannot be deleted.');
  assert.equal(fallback, 'File <b>cannot be deleted.</b>');

  const clean = restoreCueTranslation(prepareCueTranslation('Hello'), 'Привет');
  assert.equal(clean, 'Привет');
});

test('literal marker text, voice names and leading ASS overrides survive restoration', () => {
  const nested = prepareCueTranslation('We need <b><i>two</i></b> tickets.');
  assert.equal(nested.masked, 'We need *two* tickets.');
  assert.equal(restoreCueTranslation(nested, 'Нам нужны *два* билета.'), 'Нам нужны <b><i>два</i></b> билета.');
  const reference = prepareCueTranslation('<i>See ⟦0⟧</i>.');
  assert.equal(restoreCueTranslation(reference, '*См. ⟦1⟧*.'), '<i>См. ⟦0⟧</i>.');
  const voice = prepareCueTranslation('<v Anna>Hello\nworld</v>');
  assert.equal(restoreCueTranslation(voice, '*Привет*'), '<v Anna>Привет</v>');
  assert.equal(restoreCueTranslation(prepareCueTranslation('Are\nyou?'), 'Ты?'), 'Ты?');
  assert.equal(restoreCueTranslation(prepareCueTranslation('{\\an8}Goodbye'), 'Пока'), '{\\an8}Пока');
});

test('an emphasis echo is corrected only when the plain translation confirms it', async () => {
  const responses = ['Выключите *выключите* свет. ⟦2⟧ Не ** не делитесь.', 'Выключите свет. ⟦2⟧ Не делитесь.',
    'Очень *очень* важно.', 'Очень очень важно.'];
  const adapter = new AIAdapter({ Translator: { create: () => ({
    translate: async () => responses.shift(), destroy() {},
  }) } });
  const parsed = parseSubtitles('1\n00:00:01,000 --> 00:00:02,000\nTurn <i>off</i> the light.\nDo <b>not</b> share.\n\n2\n00:00:03,000 --> 00:00:04,000\nVery <i>very</i> important.');
  const result = await adapter.translateSubtitles(parsed, { sourceLanguage: 'en', targetLanguage: 'ru' });
  assert.equal(result.cues[0].text, '<i>Выключите</i> свет.\n<b>Не</b> делитесь.');
  assert.equal(result.cues[1].text, 'Очень <i>очень</i> важно.');
  assert.equal(responses.length, 0);
});

test('translation counts only cue text toward the 120,000 character limit', async () => {
  const adapter = new AIAdapter({ Translator: { create: () => ({
    translate: async (text) => text, destroy() {},
  }) } });
  const cues = Array.from({ length: 1000 }, () => ({ text: 'a'.repeat(120) }));
  const options = { sourceLanguage: 'en', targetLanguage: 'ru' };
  const result = await adapter.translateSubtitleCues({ cues }, options);
  assert.equal(result.cues.length, 1000);
  cues[0].text += 'a';
  assert.throws(() => adapter.translateSubtitleCues({ cues }, options), { code: 'limit' });
});

test('a cue is translated once even when it has multiple lines and inline tags', async () => {
  const received = [];
  const adapter = new AIAdapter({
    Translator: {
      create: () => ({
        translate: async (text) => {
          received.push(text);
          return text.replaceAll('Hello', 'Привет').replaceAll('world', 'мир').replaceAll('again', 'снова');
        },
        destroy: () => {},
      }),
    },
  });
  const parsed = parseSubtitles('WEBVTT\n\nintro\n00:00:01.000 --> 00:00:03.000 align:start\n<i>Hello</i> world\nSee you again\n');
  const translated = await adapter.translateSubtitles(parsed, { sourceLanguage: 'en', targetLanguage: 'ru' });
  assert.equal(received.length, 1);
  assert.match(received[0], /Hello.*world.*again/);
  assert.equal(translated.cues[0].id, 'intro');
  assert.equal(translated.cues[0].settings, 'align:start');
  assert.equal(translated.cues[0].startMs, 1000);
  assert.equal(translated.cues[0].text, '<i>Привет</i> мир\nSee you снова');
});

test('sentence fragments across plain cues are translated together and split back', async () => {
  const calls = [];
  const full = 'Если ты думаешь, что это лучшая идея в твоей жизни, то ты ошибаешься.';
  const adapter = new AIAdapter({ Translator: { create: () => ({
    translate: async (text) => { calls.push(text); return full; }, destroy() {},
  }) } });
  const parsed = parseSubtitles('1\n00:00:01,000 --> 00:00:02,000\nIf you think this is\n\n2\n00:00:02,100 --> 00:00:03,300\nthe best idea you\'ve ever had,\n\n3\n00:00:03,400 --> 00:00:04,600\nthen you\'re wrong.\n');
  const result = await adapter.translateSubtitles(parsed, { sourceLanguage: 'en', targetLanguage: 'ru' });
  assert.deepEqual(calls, ['If you think this is the best idea you\'ve ever had, then you\'re wrong.']);
  assert.equal(result.cues.flatMap((cue) => cue.text.split(/\s+/)).join(' '), full);
  assert.ok(result.cues.every((cue, index) => cue.text.trim()
    && cue.startMs === parsed.cues[index].startMs
    && cue.endMs === parsed.cues[index].endMs
    && cue.id === parsed.cues[index].id));
});

test('complete sentences and markup cues stay separate translation calls', async () => {
  const calls = [];
  const adapter = new AIAdapter({ Translator: { create: () => ({
    translate: async (text) => { calls.push(text); return text; }, destroy() {},
  }) } });
  const parsed = parseSubtitles('1\n00:00:01,000 --> 00:00:02,000\nFirst sentence.\n\n2\n00:00:02,100 --> 00:00:03,000\nSecond sentence.\n\n3\n00:00:03,100 --> 00:00:04,000\n<i>Marked</i> cue.\n');
  await adapter.translateSubtitles(parsed, { sourceLanguage: 'en', targetLanguage: 'ru' });
  assert.equal(calls.length, 3);
});
