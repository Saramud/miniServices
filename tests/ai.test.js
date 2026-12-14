import test from 'node:test';
import assert from 'node:assert/strict';
import { AIAdapter, MAX_AI_TEXT, splitText, validatePlan } from '../dist/shared/ai-adapter.js';
import { parseSubtitles, serializeSubtitles } from '../dist/shared/subtitles.js';
import { TOOL_REGISTRY } from '../dist/shared/tool-registry.js';

function fixture({ translate = (text) => `translated:${text}`, summarize = () => 'A concise summary.', prompt = () => '{"steps":["compress","photos-to-pdf"]}' } = {}) {
  const created = [], destroyed = [], calls = [], progress = [];
  const scope = { isSecureContext: true };
  for (const name of ['Translator', 'Summarizer', 'LanguageDetector', 'LanguageModel']) {
    scope[name] = {
      availability: async (options) => { calls.push(['availability', name, options]); return 'available'; },
      create: async (options) => {
        created.push([name, options]);
        const monitor = new EventTarget(); options.monitor(monitor);
        const event = new Event('downloadprogress'); event.loaded = 0.5; monitor.dispatchEvent(event);
        const session = {
          destroy: () => destroyed.push(name),
          translate: async (text) => { calls.push(['translate', text]); return translate(text, options); },
          summarize: async (text) => { calls.push(['summarize', text]); return summarize(text); },
          prompt: async (text, config) => { calls.push(['prompt', text, config]); return prompt(text, config); },
          detect: async () => [{ detectedLanguage: 'ru', confidence: 0.99 }],
        };
        return session;
      },
    };
  }
  return { adapter: new AIAdapter(scope), scope, created, destroyed, calls, progress, options: { sourceLanguage: 'ru', targetLanguage: 'en', onProgress: (item) => progress.push(item) } };
}

test('capability checks never create or download a model and reject missing APIs or insecure contexts', async () => {
  const f = fixture();
  assert.equal(await f.adapter.availability('summary', f.options), 'available');
  assert.equal(f.created.length, 0);
  for (const status of ['downloadable', 'downloading', 'unavailable']) {
    f.scope.Translator.availability = async () => status;
    assert.equal(await f.adapter.availability('translate', f.options), status);
  }
  delete f.scope.Translator;
  assert.equal(await f.adapter.availability('translate', f.options), 'unavailable');
  f.scope.isSecureContext = false;
  assert.equal(await f.adapter.availability('describe'), 'unavailable');
  f.scope.isSecureContext = true;
  f.scope.LanguageModel.availability = async () => { throw new Error('device'); };
  assert.equal(await f.adapter.availability('plan'), 'unavailable');
});

test('translation preserves VTT header, IDs, positioning, markup, entities, lines and every timing', async () => {
  const f = fixture({ translate: (text) => text
    .replace('Привет', 'Hello')
    .replace('мир', 'world')
    .replace('Вторая строка', 'Second line') });
  const input = parseSubtitles('WEBVTT\n\nintro\n00:00:01.234 --> 00:00:03.456 align:start\n<i>Привет</i> мир &amp;\nВторая строка\n');
  const translated = await f.adapter.translateSubtitles(input, f.options);
  assert.deepEqual(translated.cues.map(({ id, startMs, endMs, settings }) => ({ id, startMs, endMs, settings })), input.cues.map(({ id, startMs, endMs, settings }) => ({ id, startMs, endMs, settings })));
  assert.equal(translated.header, input.header);
  assert.equal(translated.cues[0].text, '<i>Hello</i> world &amp;\nSecond line');
  assert.match(serializeSubtitles(translated), /intro\n00:00:01.234 --> 00:00:03.456 align:start/);
  assert.equal(input.cues[0].text, '<i>Привет</i> мир &amp;\nВторая строка');
  const calls = f.calls.filter(([kind]) => kind === 'translate').map(([, text]) => text);
  assert.equal(calls.length, 1, 'the whole cue is translated in one request, not line by line');
  assert.ok(!calls[0].includes('<i>') && !calls[0].includes('&amp;') && !calls[0].includes('\n'));
  assert.deepEqual(f.destroyed, ['Translator']);
  assert.ok(f.progress.some((item) => item.stage === 'download' && item.progress === 0.5));
});

test('all sessions in a Russian summary bridge start synchronously and use supported summary languages', async () => {
  const f = fixture();
  const pending = f.adapter.summarize('Русский текст.', { ...f.options, targetLanguage: 'ru' });
  assert.deepEqual(f.created.map(([name]) => name), ['Translator', 'Summarizer', 'Translator']);
  assert.deepEqual(f.created[1][1].expectedInputLanguages, ['en']);
  assert.equal(f.created[1][1].outputLanguage, 'en');
  assert.equal(await pending, 'translated:A concise summary.');
  assert.equal(f.destroyed.length, 3);
  assert.deepEqual(f.calls.filter(([kind]) => kind === 'summarize').map(([, text]) => text), ['translated:Русский текст.']);
});

test('long summaries include every input piece, recursively reduce results and never truncate silently', async () => {
  const f = fixture({ summarize: (text) => text.length > 200 ? 'Short summary.' : 'Final summary.' });
  const text = 'First '.repeat(600) + 'LAST-PARAGRAPH';
  const output = await f.adapter.summarize(text, { sourceLanguage: 'en', targetLanguage: 'en' });
  assert.equal(output, 'Final summary.');
  const inputs = f.calls.filter(([kind]) => kind === 'summarize').map(([, input]) => input);
  assert.ok(inputs.some((input) => input.includes('LAST-PARAGRAPH')));
  assert.ok(inputs.length > 2);
});

test('measured input quota splits oversized chunks; quota failures free the model', async () => {
  const f = fixture();
  const create = f.scope.Summarizer.create;
  f.scope.Summarizer.create = async (options) => ({ ...await create(options), inputQuota: 500, measureInputUsage: async (text) => text.length });
  await f.adapter.summarize('word '.repeat(400), { sourceLanguage: 'en', targetLanguage: 'en' });
  assert.ok(f.calls.filter(([kind]) => kind === 'summarize').every(([, text]) => text.length <= 500));
  assert.equal(f.destroyed.length, 1);
  const bad = fixture({ summarize: (text) => text + text });
  await assert.rejects(bad.adapter.summarize('word '.repeat(800), { sourceLanguage: 'en', targetLanguage: 'en' }), { code: 'quota' });
  assert.equal(bad.destroyed.length, 1);
});

test('empty, same-language and oversized input is rejected before creating a model', async () => {
  const f = fixture();
  assert.throws(() => f.adapter.summarize('', f.options), { code: 'empty' });
  assert.throws(() => f.adapter.summarize('x'.repeat(MAX_AI_TEXT + 1), f.options), { code: 'limit' });
  assert.throws(() => f.adapter.translateSegments(['text'], { sourceLanguage: 'en', targetLanguage: 'en' }), { code: 'same-language' });
  assert.equal(f.created.length, 0);
});

test('cancellation destroys active sessions and late model creations without using their results', async () => {
  const f = fixture();
  let resolve;
  f.scope.Translator.create = () => new Promise((done) => { resolve = done; });
  const controller = new AbortController();
  const pending = f.adapter.translateSegments(['text'], { ...f.options, signal: controller.signal });
  controller.abort();
  let destroyed = false;
  resolve({ destroy() { destroyed = true; }, translate() { assert.fail('cancelled session must not run'); } });
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(destroyed, true);
});

test('failure of one model frees siblings even when they finish creating later', async () => {
  const f = fixture();
  let resolve;
  f.scope.Summarizer.create = () => Promise.reject(new Error('download failed'));
  f.scope.Translator.create = () => new Promise((done) => { resolve = done; });
  const pending = f.adapter.summarize('text', f.options);
  await assert.rejects(pending, /download failed/);
  let destroyed = false;
  resolve({ destroy() { destroyed = true; } });
  await new Promise((done) => setImmediate(done));
  assert.equal(destroyed, true);
});

test('plans reject unknown tools, duplicates, incompatible types and oversized chains', async () => {
  assert.deepEqual(validatePlan({ steps: ['compress', 'photos-to-pdf'] }, TOOL_REGISTRY), ['compress', 'photos-to-pdf']);
  assert.deepEqual(validatePlan({ steps: [] }, TOOL_REGISTRY), []);
  for (const steps of [['shell'], ['compress', 'compress'], ['compress', 'subtitles'], Array(6).fill('print')]) {
    assert.throws(() => validatePlan({ steps }, TOOL_REGISTRY), { code: 'plan' });
  }
  const f = fixture();
  assert.deepEqual(await f.adapter.plan('Собрать фото', TOOL_REGISTRY, { sourceLanguage: 'ru' }), ['compress', 'photos-to-pdf']);
  assert.deepEqual(f.created.map(([name]) => name), ['Translator', 'LanguageModel']);
  const call = f.calls.find(([kind]) => kind === 'prompt');
  assert.equal(call[1][1].content, 'translated:Собрать фото');
  assert.ok(call[2].responseConstraint.properties.steps);
});

test('image descriptions declare the image modality, accept a Blob and release the session', async () => {
  const f = fixture({ prompt: () => 'A blue square.' });
  const image = new Blob(['image']);
  assert.equal(await f.adapter.describe(image), 'A blue square.');
  assert.ok(f.created[0][1].expectedInputs.some(({ type }) => type === 'image'));
  assert.equal(f.calls.find(([kind]) => kind === 'prompt')[1][0].content[1].value, image);
  assert.deepEqual(f.destroyed, ['LanguageModel']);
});

test('chunking is lossless and never splits a surrogate pair', () => {
  const text = 'a'.repeat(2399) + '😀' + 'last';
  const chunks = splitText(text);
  assert.equal(chunks.join(''), text);
  assert.ok(chunks.every((chunk) => !/[\uD800-\uDBFF]$/.test(chunk)));
});
