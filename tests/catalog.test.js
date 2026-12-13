import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { normalizeSearch } from '../dist/shared/catalog.js';
import { parseHiddenToolIds } from '../dist/shared/hidden-tools.js';
import { withSiteBase } from '../dist/shared/site-path.js';
import { TOOL_REGISTRY } from '../dist/shared/tool-registry.js';

test('search normalization handles case, ё and punctuation', () => {
  assert.equal(normalizeSearch('  Объединить Ё-файлы  '), 'объединить е файлы');
  assert.equal(normalizeSearch('PDF → JPG'), 'pdf jpg');
  assert.equal(normalizeSearch(''), '');
});

test('registry entries expose both routes and readable titles', () => {
  for (const tool of TOOL_REGISTRY) {
    assert.match(tool.ru, /^\/.*\/$/, tool.id);
    assert.match(tool.en, /^\/en\/.*\/$/, tool.id);
    assert.ok(tool.titleRu, tool.id);
    assert.ok(tool.titleEn, tool.id);
  }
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
    assert.ok(!html.includes('catalogScenarios'), file);
    assert.ok(!html.includes('scenario-card'), file);
    assert.ok(!html.includes(file.includes('/en/') ? './prepare-photos/' : './podgotovit-fotografii/'), file);
    assert.ok(!html.includes(file.includes('/en/') ? './prepare-documents/' : './podgotovit-dokumenty/'), file);
    for (const [slug, category] of Object.entries(expected)) {
      const block = html.match(new RegExp(`<a class="catalog-card"[^>]*href="\\${prefix}${slug}/"[^>]*>`))?.[0];
      assert.ok(block, `${file}: ${slug}`);
      assert.ok(block.includes(`data-category="${category}"`), `${file}: ${slug} category`);
      assert.ok(/data-tags="[^"]+"/.test(block), `${file}: ${slug} tags`);
    }
  }
});


test('hidden tool ids are restored safely from local storage', () => {
  assert.deepEqual(parseHiddenToolIds(''), []);
  assert.deepEqual(parseHiddenToolIds('not json'), []);
  assert.deepEqual(parseHiddenToolIds('{"id":"merge-pdf"}'), []);
  assert.deepEqual(parseHiddenToolIds('["merge-pdf", 3, "", "merge-pdf", "compress-pdf"]'), [
    'merge-pdf',
    'compress-pdf',
  ]);
});

test('site routes keep the Pages base path', () => {
  assert.equal(withSiteBase('/en/photos-to-pdf/', '/miniServices/'), '/miniServices/en/photos-to-pdf/');
  assert.equal(withSiteBase('/szhat-foto/', '/'), '/szhat-foto/');
  assert.equal(withSiteBase('/x/', '/miniServices'), '/miniServices/x/');
});
