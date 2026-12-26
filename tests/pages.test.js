import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  ROUTE_PAIRS,
  cleanRouteToHtml,
} from '../scripts/stage-release.js';

const DIST = 'dist';
const TOOL_PAIRS = ROUTE_PAIRS.filter(
  ({ name }) => name !== 'catalog' && name !== 'about',
);

function readPage(route) {
  return fs.readFileSync(`${DIST}/${cleanRouteToHtml(route)}`, 'utf8');
}

test('all clean routes exist as static HTML', () => {
  for (const pair of ROUTE_PAIRS) {
    assert.ok(fs.existsSync(`${DIST}/${cleanRouteToHtml(pair.ru)}`));
    assert.ok(fs.existsSync(`${DIST}/${cleanRouteToHtml(pair.en)}`));
    assert.match(readPage(pair.ru), /<html lang="ru"/);
    assert.match(readPage(pair.en), /<html lang="en"/);
  }
});

test('tool forms expose the picker before revealing settings in both languages', () => {
  const css = fs.readFileSync(`${DIST}/refresh.css`, 'utf8');
  assert.match(css, /body:not\(\[data-has-file="true"\]\) \[data-file-ready\][^{]*\{\s*display: none/);
  for (const { ru, en } of TOOL_PAIRS) {
    for (const route of [ru, en]) {
      const page = readPage(route);
      const picker = page.indexOf('id="fileInput"');
      assert.ok(picker > 0 && page.indexOf('data-file-ready') > picker, route);
      assert.match(page, /aria-labelledby="dropTitle"/, route);
      assert.match(page, /<details class="guide" id="guide">/, route);
    }
  }
});

test('photo tools offer custom limits and create unrestricted PDFs by default', () => {
  for (const route of ['/szhat-foto/', '/en/batch-image-compressor/']) {
    const page = readPage(route);
    assert.match(page, /id="limitMb"[^>]*value="1"/);
    assert.match(page, /data-photo-preset="1" aria-pressed="true"/);
    assert.match(page, /id="compressionAdvanced"/);
    assert.match(page, /id="compressBtn"/);
  }
  for (const route of ['/foto-v-pdf/', '/en/photos-to-pdf/']) {
    const page = readPage(route);
    assert.match(page, /<select[^>]*id="paperSelect"/, route);
    assert.match(page, /<select[^>]*id="weightSelect"/, route);
    assert.match(page, /<option value="none" selected>/, route);
    assert.match(page, /<option value="limit">/, route);
  }
});

test('photo compression offers a 200 KB preset first and keeps 1 MB as the default', () => {
  for (const [route, label, phrase] of [
    ['/szhat-foto/', '200 КБ', 'Нажмите «200 КБ»'],
    ['/en/batch-image-compressor/', '200 KB', 'Choose “200 KB”'],
  ]) {
    const page = readPage(route);
    const presets = [...page.matchAll(/<button[^>]*data-photo-preset="([^"]+)"[^>]*>([^<]+)<\/button>/g)];
    assert.deepEqual(
      presets.map(([, value]) => value),
      ['0.2', '0.5', '1', '2', 'custom'],
      route,
    );
    assert.equal(presets[0][2], label, route);
    const defaultPreset = presets.find((match) => match[1] === '1');
    assert.ok(defaultPreset && defaultPreset[0].includes('aria-pressed="true"'), route);
    const faq = page.match(/<section class="seo-faq"[\s\S]*?<\/section>/)?.[0] || '';
    assert.ok(faq.includes(phrase), `${route}: FAQ mentions ${label}`);
  }
});

test('inline prose links define a 24px touch target in refresh.css', () => {
  const css = fs.readFileSync(`${DIST}/refresh.css`, 'utf8');
  const rule = css.match(
    /\.related-tools a,\s*\.about__content p a,\s*\.help a,\s*\.guide a,\s*\.seo-faq a\s*\{([^}]*)\}/,
  );
  assert.ok(rule, 'inline prose link rule is present');
  assert.match(rule[1], /padding-block:\s*4px/);
  assert.match(rule[1], /line-height:\s*1\.5/);
});

test('photos-to-PDF pilot keeps one primary action per state and no empty result shell', () => {
  for (const route of ['/foto-v-pdf/', '/en/photos-to-pdf/']) {
    const page = readPage(route);
    assert.equal(page.includes('result-panel'), false, route);
    assert.equal(page.includes('mobileDownloadBtn'), false, route);
    assert.equal((page.match(/id="downloadBtn"/g) || []).length, 1, route);
    assert.match(page, /id="buildBtn"/, route);
    assert.match(page, /id="buildProgress"/, route);
    assert.match(page, /class="queue photo-grid" id="queue"/, route);
    assert.match(page, /id="continueCompress"/, route);
    assert.match(page, /id="continueSign"/, route);
  }
});

test('photos-to-PDF pilot accepts HEIC as a preflight input in both languages', () => {
  for (const route of ['/foto-v-pdf/', '/en/photos-to-pdf/']) {
    const page = readPage(route);
    const input = page.match(/<input\b[^>]*\bid="fileInput"[^>]*>/)?.[0] || '';
    assert.match(input, /accept="[^"]*image\/heic[^"]*"/, route);
    assert.match(input, /accept="[^"]*\.heic[^"]*"/, route);
    assert.match(page, /id="heicPrep"/, route);
    assert.match(page, /id="convertHeicBtn"/, route);
    assert.match(page, /id="cancelHeicBtn"/, route);
    assert.match(page, /id="heicRecovery"/, route);
    assert.match(page, /id="chooseAnotherPhoto"/, route);
    assert.match(page, /id="tryHeicConverter"/, route);
  }
});

test('the compression result offers a local handoff to photos-to-PDF', () => {
  for (const [route, target] of [
    ['/szhat-foto/', '../foto-v-pdf/'],
    ['/en/batch-image-compressor/', '../photos-to-pdf/'],
  ]) {
    const page = readPage(route);
    const link = page.match(/<a id="continuePdf"[^>]*>/)?.[0] || '';
    assert.ok(link.includes(`href="${target}"`), route);
    assert.ok(link.includes('hidden'), route);
  }
});

test('both catalogs link to every same-language tool', () => {
  const ru = readPage('/');
  const en = readPage('/en/');
  for (const pair of TOOL_PAIRS) {
    const ruPath = pair.ru.replace(/^\/|\/$/g, '');
    const enPath = pair.en.replace(/^\/en\/|\/$/g, '');
    assert.ok(ru.includes(`href="./${ruPath}/"`), `RU catalogue misses ${ruPath}`);
    assert.ok(en.includes(`href="./${enPath}/"`), `EN catalogue misses ${enPath}`);
  }
});

test('catalog and tool footers link to the privacy information in their language', () => {
  for (const { name, ru, en } of ROUTE_PAIRS) {
    const href = { catalog: './about/', about: './' }[name] || '../about/';
    for (const route of [ru, en]) {
      const footer = readPage(route).split('<footer')[1];
      assert.ok(footer.includes(`href="${href}"`), route);
      if (name === 'about') assert.match(footer, /aria-current="page"/);
    }
  }
});

test('each page has an explicit equivalent-language link', () => {
  for (const pair of ROUTE_PAIRS) {
    const ru = readPage(pair.ru);
    const en = readPage(pair.en);
    assert.match(ru, /hreflang="en"/);
    assert.match(ru, /data-set-lang="en"/);
    assert.match(en, /hreflang="ru"/);
    assert.match(en, /data-set-lang="ru"/);
  }
});

test('local pages do not contain a fictional canonical or hreflang tag', () => {
  for (const pair of ROUTE_PAIRS) {
    for (const route of [pair.ru, pair.en]) {
      const html = readPage(route);
      assert.equal(html.includes('rel="canonical"'), false, route);
      assert.equal(html.includes('hreflang="x-default"'), false, route);
    }
  }
});

test('every page has a unique title and description and one H1', () => {
  const titles = new Set();
  const descriptions = new Set();
  for (const pair of ROUTE_PAIRS) {
    for (const route of [pair.ru, pair.en]) {
      const html = readPage(route);
      const title = html.match(/<title>([^<]+)<\/title>/)?.[1].trim();
      const description = html.match(/<meta\s+name="description"\s+content="([^"]+)"/)?.[1].trim();
      assert.ok(title && !titles.has(title), route);
      assert.ok(description && !descriptions.has(description), route);
      titles.add(title);
      descriptions.add(description);
      assert.equal((html.match(/<h1\b/g) || []).length, 1, route);
    }
  }
});

test('related links connect every tool to at least two others in each language', () => {
  for (const lang of ['ru', 'en']) {
    const sources = new Map(TOOL_PAIRS.map(pair => [pair[lang], new Set()]));
    for (const route of sources.keys()) {
      const main = readPage(route).match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1];
      const paragraph = main?.match(/<p class="related-tools">([\s\S]*?)<\/p>/)?.[1];
      assert.ok(paragraph, `${route} has no related tools`);
      const targets = new Set();
      for (const [, href] of paragraph.matchAll(/<a href="([^"]+)">[^<]+<\/a>/g)) {
        assert.match(href, /^\.\.\/[a-z0-9-]+\/$/, route);
        const target = new URL(href, 'https://example.test' + route).pathname;
        assert.notEqual(target, route);
        assert.ok(sources.has(target), `${route} -> ${href}`);
        targets.add(target);
        sources.get(target).add(route);
      }
      assert.ok(targets.size >= 2 && targets.size <= 3, route);
    }
    for (const [route, incoming] of sources) {
      assert.ok(incoming.size >= 2, `${route} has only ${incoming.size} sources`);
    }
  }
});

test('every tool page has one visible back-to-catalog link and catalogs do not', () => {
  for (const { ru, en } of TOOL_PAIRS) {
    for (const [route, text] of [[ru, '← Все инструменты'], [en, '← All tools']]) {
      const html = readPage(route);
      const links = [...html.matchAll(/<a class="back-to-catalog" href="\.\.\/">([^<]+)<\/a>/g)];
      assert.equal(links.length, 1, `${route}: back-to-catalog count`);
      assert.equal(links[0][1], text, `${route}: back-to-catalog text`);
      assert.match(html, /<main\b[^>]*>\s*<a class="back-to-catalog" href="\.\.\/">/, `${route}: back link starts the main area`);
    }
  }
  for (const route of ['/', '/en/', '/about/', '/en/about/']) {
    assert.equal(readPage(route).includes('back-to-catalog'), false, route);
  }
});

test('priority tools expose visible FAQ content in both languages', () => {
  const routes = [
    '/szhat-foto/', '/en/batch-image-compressor/',
    '/foto-v-pdf/', '/en/photos-to-pdf/',
    '/pechat-na-a4/', '/en/print-image-on-multiple-pages/',
    '/sinhronizaciya-subtitrov/', '/en/subtitle-sync/',
    '/raspoznat-tekst-s-foto/', '/en/image-to-text/',
    '/obedinit-pdf/', '/en/merge-pdf/',
    '/szhat-pdf/', '/en/compress-pdf/',
    '/pdf-v-jpg/', '/en/pdf-to-jpg/',
    '/podpisat-pdf/', '/en/sign-pdf/',
    '/konverter-izobrazheniy/', '/en/image-converter/',
  ];
  for (const route of routes) {
    const page = readPage(route);
    const section = page.match(/<section class="seo-faq"[\s\S]*?<\/section>/)?.[0] || '';
    assert.ok(section, `${route} has no visible FAQ`);
    assert.equal((section.match(/<details>/g) || []).length, 3, route);
    assert.equal((section.match(/<summary>/g) || []).length, 3, route);
    assert.equal((page.match(/id="faq-title"/g) || []).length, 1, route);
  }
});

test('every page loads the client-side navigation module once', () => {
  for (const pair of ROUTE_PAIRS) {
    for (const route of [pair.ru, pair.en]) {
      const html = readPage(route);
      const scripts =
        html.match(
          /<script type="module" src="[^"]*shared\/nav\.js"><\/script>/g,
        ) || [];
      assert.equal(scripts.length, 1, route);
    }
  }
});

test('all relative href and src values resolve inside dist', () => {
  for (const pair of ROUTE_PAIRS) {
    for (const route of [pair.ru, pair.en]) {
      const file = path.join(DIST, cleanRouteToHtml(route));
      const html = fs.readFileSync(file, 'utf8');
      for (const match of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
        const value = match[1];
        if (/^(?:https?:|mailto:|#|data:)/.test(value)) continue;
        const clean = value.split('#')[0].split('?')[0];
        if (!clean) continue;
        let target = path.resolve(path.dirname(file), clean);
        if (!fs.existsSync(target) && !path.extname(target)) {
          target = path.join(target, 'index.html');
        }
        assert.ok(fs.existsSync(target), `${route} -> ${value}`);
      }
    }
  }
});
