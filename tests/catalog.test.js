import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { normalizeSearch } from '../dist/shared/catalog.js';
import { SCENARIOS, ScenarioFlow, scenarioById } from '../dist/shared/flow.js';
import { TOOL_REGISTRY } from '../dist/shared/tool-registry.js';

test('search normalization handles case, ё and punctuation', () => {
  assert.equal(normalizeSearch('  Объединить Ё-файлы  '), 'объединить е файлы');
  assert.equal(normalizeSearch('PDF → JPG'), 'pdf jpg');
  assert.equal(normalizeSearch(''), '');
});

test('a scenario advances, skips and invalidates only derived steps', () => {
  const scenario = scenarioById('pdf');
  const flow = new ScenarioFlow(scenario);
  assert.equal(flow.current, 'merge-pdf');
  flow.complete({ name: 'merged.pdf' });
  assert.equal(flow.current, 'organize-pdf');
  flow.complete({ name: 'organized.pdf' });
  assert.equal(flow.current, 'split-pdf');
  flow.complete({ name: 'split.zip' });
  assert.equal(flow.done, true);

  const again = new ScenarioFlow(scenario);
  again.complete({ name: 'merged.pdf' });
  again.complete({ name: 'organized.pdf' });
  again.back();
  assert.equal(again.current, 'organize-pdf');
  assert.equal(again.outputFor('merge-pdf')?.name, 'merged.pdf');
  assert.equal(again.outputFor('organize-pdf'), null);
  again.back();
  assert.equal(again.current, 'merge-pdf');
  assert.equal(again.outputFor('merge-pdf'), null);

  const skip = new ScenarioFlow(scenario);
  skip.skip();
  assert.equal(skip.current, 'organize-pdf');
});

test('every scenario starts with a real tool from the registry', () => {
  assert.equal(SCENARIOS.length, 4);
  const ids = new Set(TOOL_REGISTRY.map((tool) => tool.id));
  for (const scenario of SCENARIOS) {
    assert.ok(ids.has(scenario.start), scenario.id);
    for (const step of scenario.steps) assert.ok(ids.has(step), `${scenario.id}: ${step}`);
  }
  assert.deepEqual(new ScenarioFlow(scenarioById('documents')).remaining(), [
    'photos-to-pdf', 'merge-pdf', 'organize-pdf',
  ]);
});

test('both catalogs contain one card per tool with category and search tags', () => {
  const expectedRu = {
    'skaner-dokumentov': 'pdf',
    'perevesti-subtitry': 'text',
    'audio-v-tekst': 'text',
    'raspoznat-tekst-s-foto': 'text',
    'pdf-v-tekst': 'pdf',
    'udalit-fon': 'image',
    'foto-na-dokumenty': 'image',
    'video-v-mp3': 'video',
    'szhat-video': 'video',
    'video-v-gif': 'video',
    'heic-v-jpg': 'image',
    'perevesti-pdf': 'pdf',
    'konspekt-pdf': 'pdf',
    'pechat-na-a4': 'image',
    'foto-v-pdf': 'pdf',
    'szhat-foto': 'image',
    'konverter-izobrazheniy': 'image',
    'izmenit-razmer-foto': 'image',
    'obrezat-foto': 'image',
    'udalit-exif': 'image',
    'pdf-v-jpg': 'pdf',
    'szhat-pdf': 'pdf',
    'podpisat-pdf': 'pdf',
    'obedinit-pdf': 'pdf',
    'razdelit-pdf': 'pdf',
    'stranicy-pdf': 'pdf',
    'konvertirovat-video': 'video',
    'video-v-srt': 'text',
    'sinhronizaciya-subtitrov': 'text',
  };
  const expectedEn = {
    'document-scanner': 'pdf',
    'translate-subtitles': 'text',
    'audio-to-text': 'text',
    'image-to-text': 'text',
    'pdf-to-text': 'pdf',
    'remove-background': 'image',
    'id-photo-maker': 'image',
    'video-to-mp3': 'video',
    'compress-video': 'video',
    'video-to-gif': 'video',
    'heic-to-jpg': 'image',
    'translate-pdf': 'pdf',
    'summarize-pdf': 'pdf',
    'print-image-on-multiple-pages': 'image',
    'photos-to-pdf': 'pdf',
    'batch-image-compressor': 'image',
    'image-converter': 'image',
    'resize-image': 'image',
    'crop-image': 'image',
    'remove-exif': 'image',
    'pdf-to-jpg': 'pdf',
    'compress-pdf': 'pdf',
    'sign-pdf': 'pdf',
    'merge-pdf': 'pdf',
    'split-pdf': 'pdf',
    'organize-pdf': 'pdf',
    'video-converter': 'video',
    'video-to-srt': 'text',
    'subtitle-sync': 'text',
  };
  for (const [file, prefix, expected] of [
    ['dist/index.html', './', expectedRu],
    ['dist/en/index.html', './', expectedEn],
  ]) {
    const html = fs.readFileSync(file, 'utf8');
    assert.match(html, /id="catalogSearch"/, file);
    assert.match(html, /shared\/catalog\.js/, file);
    assert.match(html, /id="catalogScenarios"/, file);
    assert.ok(html.includes(file.includes('/en/') ? './prepare-photos/' : './podgotovit-fotografii/'), file);
    assert.ok(html.includes(file.includes('/en/') ? './prepare-documents/' : './podgotovit-dokumenty/'), file);
    assert.equal((html.match(/class="scenario-card"/g) || []).length, 3, file);
    for (const [slug, category] of Object.entries(expected)) {
      const block = html.match(new RegExp(`<a class="catalog-card"[^>]*href="\\${prefix}${slug}/"[^>]*>`))?.[0];
      assert.ok(block, `${file}: ${slug}`);
      assert.ok(block.includes(`data-category="${category}"`), `${file}: ${slug} category`);
      assert.ok(/data-tags="[^"]+"/.test(block), `${file}: ${slug} tags`);
    }
  }
});
