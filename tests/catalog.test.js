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


const SEARCH_STOP_WORDS = new Set([
  'в', 'во', 'на', 'и', 'или', 'для', 'с', 'со', 'по', 'из', 'к',
  'the', 'a', 'an', 'to', 'for', 'of', 'and', 'or', 'in', 'on', 'with',
]);

function cardTokens(text) {
  return normalizeSearch(text).split(' ').filter((token) => token && !SEARCH_STOP_WORDS.has(token));
}

function parseCatalogCards(file) {
  const html = fs.readFileSync(file, 'utf8');
  const cards = [];
  for (const match of html.matchAll(/<a\b[^>]*class="catalog-card"[^>]*>[\s\S]*?<\/a>/g)) {
    const block = match[0];
    const open = block.match(/^<a\b[^>]*>/)?.[0] || '';
    const href = open.match(/href="([^"]+)"/)?.[1] || '';
    const slug = href.replace(/\/+$/, '').split('/').pop() || '';
    const tags = open.match(/data-tags="([^"]*)"/)?.[1] ?? null;
    const label = block.match(/class="catalog-card__label"[^>]*>([\s\S]*?)<\/span>/)?.[1] || '';
    const desc = block.match(/class="catalog-card__desc"[^>]*>([\s\S]*?)<\/span>/)?.[1] || '';
    cards.push({
      slug,
      tags,
      // Same haystack as catalog.js: card.textContent (label + description) plus data-tags.
      haystack: normalizeSearch(`${label}${desc} ${tags || ''}`),
    });
  }
  return cards;
}

function searchCatalogCards(cards, query) {
  const wanted = cardTokens(query);
  return cards
    .filter((card) => wanted.every((token) => card.haystack.includes(token)))
    .map((card) => card.slug);
}

test('catalog card tags stay scoped to their tool and find household synonyms', () => {
  const ru = parseCatalogCards('dist/index.html');
  const en = parseCatalogCards('dist/en/index.html');
  assert.equal(ru.length, 29);
  assert.equal(en.length, 29);

  for (const [file, cards] of [['dist/index.html', ru], ['dist/en/index.html', en]]) {
    for (const card of cards) {
      assert.ok(card.tags && card.tags.trim(), `${file}: ${card.slug} tags`);
    }
  }

  // English tags must not carry Russian leftovers.
  for (const card of en) {
    assert.ok(!/[а-яё]/i.test(card.tags), `dist/en/index.html: ${card.slug} has Cyrillic tags: ${card.tags}`);
  }

  const forbiddenRu = {
    'skaner-dokumentov': ['text', 'текст', 'audio', 'аудио', 'notes', 'конспект', 'перевод', 'translate', 'subtitles'],
    'pdf-v-tekst': ['фон', 'background', 'id', 'документы'],
    'perevesti-pdf': ['конспект', 'содержание', 'резюме', 'summary', 'summarize', 'ai'],
    'konspekt-pdf': ['перевод', 'переводчик', 'translate'],
    'perevesti-subtitry': ['сканер', 'scan', 'документ', 'text', 'текст', 'audio', 'аудио', 'notes', 'конспект'],
    'audio-v-tekst': ['сканер', 'scan', 'документ', 'notes', 'конспект', 'перевод', 'translate', 'subtitles'],
    'udalit-fon': ['ocr', 'text', 'текст', 'id', 'документы'],
    'foto-na-dokumenty': ['фон', 'background', 'ocr', 'text', 'текст'],
    'raspoznat-tekst-s-foto': ['фон', 'background', 'id'],
  };
  const forbiddenEn = {
    'document-scanner': ['text', 'audio', 'notes', 'translate', 'subtitles'],
    'pdf-to-text': ['background', 'id'],
    'translate-pdf': ['summary', 'summarize', 'ai'],
    'summarize-pdf': ['translate'],
    'translate-subtitles': ['scanner', 'document', 'audio', 'notes'],
    'audio-to-text': ['scanner', 'document', 'notes', 'translate', 'subtitles'],
    'remove-background': ['ocr', 'text', 'id'],
    'id-photo-maker': ['background', 'ocr'],
    'image-to-text': ['background', 'id'],
  };
  for (const [cards, forbidden, file] of [
    [ru, forbiddenRu, 'dist/index.html'],
    [en, forbiddenEn, 'dist/en/index.html'],
  ]) {
    const bySlug = new Map(cards.map((card) => [card.slug, card]));
    for (const [slug, banned] of Object.entries(forbidden)) {
      const card = bySlug.get(slug);
      assert.ok(card, `${file}: ${slug}`);
      const tags = new Set(normalizeSearch(card.tags).split(' '));
      for (const tag of banned) {
        assert.ok(!tags.has(tag), `${file}: ${slug} must not have tag ${tag}`);
      }
    }
  }

  const expectExact = (cards, query, expected, label) => {
    assert.deepEqual(
      [...searchCatalogCards(cards, query)].sort(),
      [...expected].sort(),
      `${label}: search “${query}”`,
    );
  };

  expectExact(ru, 'фон', ['udalit-fon'], 'RU');
  expectExact(ru, 'сканер', ['skaner-dokumentov'], 'RU');
  expectExact(ru, 'аудио', ['video-v-mp3', 'audio-v-tekst'], 'RU');
  expectExact(ru, 'паспорт', ['foto-na-dokumenty'], 'RU');
  for (const query of ['госуслуги', 'виза', '3х4', '35х45', 'анкета']) {
    expectExact(ru, query, ['foto-na-dokumenty'], 'RU');
  }
  expectExact(ru, '200 кб', ['szhat-foto'], 'RU');
  expectExact(ru, '200кб', ['szhat-foto'], 'RU');
  expectExact(ru, 'перевернуть', ['stranicy-pdf', 'obrezat-foto'], 'RU');
  expectExact(ru, 'объединить', ['obedinit-pdf'], 'RU');
  expectExact(ru, 'сжать фотографии', ['szhat-foto'], 'RU');
  expectExact(ru, 'водяной', [], 'RU');
  for (const query of ['роспись', 'штамп', 'договор']) {
    expectExact(ru, query, ['podpisat-pdf'], 'RU');
  }
  expectExact(ru, 'iphone', ['heic-v-jpg'], 'RU');
  assert.ok(searchCatalogCards(ru, 'вес').includes('szhat-pdf'), 'RU: вес should find Сжать PDF');

  expectExact(en, 'merge', ['merge-pdf'], 'EN');
  expectExact(en, 'recognize', ['image-to-text'], 'EN');
  expectExact(en, 'passport', ['id-photo-maker'], 'EN');
  for (const query of ['visa', '3x4', '35x45']) {
    expectExact(en, query, ['id-photo-maker'], 'EN');
  }
  expectExact(en, '200 kb', ['batch-image-compressor'], 'EN');
  expectExact(en, '200kb', ['batch-image-compressor'], 'EN');
  expectExact(en, 'flip', ['organize-pdf', 'crop-image'], 'EN');
  expectExact(en, 'stamp', ['sign-pdf'], 'EN');
  expectExact(en, 'contract', ['sign-pdf'], 'EN');
  expectExact(en, 'iphone', ['heic-to-jpg'], 'EN');
  expectExact(en, 'фон', [], 'EN');
  for (const slug of ['compress-pdf', 'compress-video', 'batch-image-compressor']) {
    assert.ok(searchCatalogCards(en, 'weight').includes(slug), `EN: weight should find ${slug}`);
  }
  assert.ok(searchCatalogCards(en, 'combine').includes('photos-to-pdf'), 'EN: combine should find Photos to PDF');
});

test('catalogs expose quick task links, a noscript notice and the customize-list control', () => {
  const expected = {
    'dist/index.html': {
      slugs: ['foto-v-pdf', 'szhat-foto', 'podpisat-pdf', 'skaner-dokumentov', 'obedinit-pdf'],
      label: 'Настроить список',
      aria: 'Настроить список инструментов',
      fileLabel: 'Подобрать по файлу',
    },
    'dist/en/index.html': {
      slugs: ['photos-to-pdf', 'batch-image-compressor', 'sign-pdf', 'document-scanner', 'merge-pdf'],
      label: 'Customize list',
      aria: 'Customize the tool list',
      fileLabel: 'Pick a file',
    },
  };
  for (const [file, { slugs, label, aria, fileLabel }] of Object.entries(expected)) {
    const html = fs.readFileSync(file, 'utf8');
    const pick = html.match(/<button[^>]*id="catalogFileButton"[^>]*>[\s\S]*?<\/button>/)?.[0];
    assert.ok(pick, `${file}: pick-by-file button`);
    assert.ok(pick.includes('catalog-icons.svg#icon-file-plus'), `${file}: pick-by-file icon`);
    assert.ok(pick.includes(`<span>${fileLabel}</span>`), `${file}: pick-by-file label`);
    const quick = html.match(/<nav class="catalog-quick"[\s\S]*?<\/nav>/)?.[0];
    assert.ok(quick, `${file}: quick tasks nav`);
    const links = [...quick.matchAll(/<a href="\.\/([^"]+)\/">([^<]+)<\/a>/g)];
    assert.deepEqual(links.map((match) => match[1]), slugs, `${file}: quick links`);
    assert.ok(!/catalog-card|scenario-card|catalog-card__chevron/.test(quick), `${file}: quick tasks must be plain links`);
    assert.match(html, /<noscript>[\s\S]*class="catalog-noscript"[\s\S]*<\/noscript>/, `${file}: noscript`);
    const edit = html.match(/<button class="catalog-edit"[^>]*>[\s\S]*?<\/button>/)?.[0];
    assert.ok(edit, `${file}: edit button`);
    assert.ok(edit.includes(`id="catalogEdit"`), `${file}: edit button id`);
    assert.ok(edit.includes('aria-controls="catalogGrid"'), `${file}: edit button controls the grid`);
    assert.ok(edit.includes(`aria-label="${aria}"`), `${file}: edit button aria-label`);
    assert.ok(edit.includes(`<span id="catalogEditLabel">${label}</span>`), `${file}: initial edit label`);
    const head = html.match(/<div class="catalog-toolbar__head">[\s\S]*?<\/div>/)?.[0];
    assert.ok(head && !head.includes('catalogEdit'), `${file}: edit button moved out of the heading row`);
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
