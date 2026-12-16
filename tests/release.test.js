import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  allRoutes,
  build404,
  buildRobots,
  buildSitemap,
  cleanRouteToHtml,
  extractFaq,
  injectSeo,
  normalizeOrigin,
  ROUTE_PAIRS,
  stageRelease,
} from '../scripts/stage-release.js';

const ORIGIN = 'https://example.test';
const PAGE_HTML =
  '<!doctype html><html><head><title>x</title></head><body></body></html>';

function tempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mini-release-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function writeFakeDist(distDir, { omitRoute } = {}) {
  for (const item of allRoutes()) {
    if (item.route === omitRoute) continue;
    const file = path.join(distDir, cleanRouteToHtml(item.route));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, PAGE_HTML, 'utf8');
  }
  fs.writeFileSync(path.join(distDir, 'app.js'), '// static\n', 'utf8');
}

test('release origin must be a clean HTTPS origin', () => {
  assert.equal(normalizeOrigin('https://example.test/'), ORIGIN);
  assert.throws(() => normalizeOrigin('http://example.test'), /HTTPS/);
  assert.throws(() => normalizeOrigin('https://example.test/sub'), /origin/i);
  assert.throws(() => normalizeOrigin('not a url'), /HTTPS/);
});

test('every route forms a mutual RU/EN pair', () => {
  const routes = allRoutes();
  assert.equal(routes.length, ROUTE_PAIRS.length * 2);
  assert.equal(routes.filter((item) => item.lang === 'ru').length, ROUTE_PAIRS.length);
  assert.equal(routes.filter((item) => item.lang === 'en').length, ROUTE_PAIRS.length);
  assert.equal(cleanRouteToHtml('/'), 'index.html');
  assert.equal(cleanRouteToHtml('/en/'), 'en/index.html');
  assert.equal(
    cleanRouteToHtml('/en/photos-to-pdf/'),
    'en/photos-to-pdf/index.html',
  );
  assert.equal(
    cleanRouteToHtml('/konvertirovat-video/'),
    'konvertirovat-video/index.html',
  );
  assert.equal(
    cleanRouteToHtml('/en/video-converter/'),
    'en/video-converter/index.html',
  );
  assert.equal(
    cleanRouteToHtml('/video-v-srt/'),
    'video-v-srt/index.html',
  );
  assert.equal(
    cleanRouteToHtml('/en/video-to-srt/'),
    'en/video-to-srt/index.html',
  );
  assert.equal(
    cleanRouteToHtml('/obedinit-pdf/'),
    'obedinit-pdf/index.html',
  );
  assert.equal(
    cleanRouteToHtml('/en/organize-pdf/'),
    'en/organize-pdf/index.html',
  );
});

test('injectSeo adds self canonical and both language alternates', () => {
  const item = allRoutes().find((entry) => entry.route === '/en/photos-to-pdf/');
  const html = injectSeo(
    '<!doctype html><html><head><title>x</title></head><body></body></html>',
    ORIGIN,
    item,
  );

  assert.match(
    html,
    /<link rel="canonical" href="https:\/\/example\.test\/en\/photos-to-pdf\/">/,
  );
  assert.match(
    html,
    /hreflang="ru" href="https:\/\/example\.test\/foto-v-pdf\/"/,
  );
  assert.match(
    html,
    /hreflang="en" href="https:\/\/example\.test\/en\/photos-to-pdf\/"/,
  );
  assert.match(html, /hreflang="x-default" href="https:\/\/example\.test\/foto-v-pdf\/"/);
  assert.equal((html.match(/rel="canonical"/g) || []).length, 1);
});

const FAQ_HTML = `
<section class="seo-faq" aria-labelledby="faq-title">
  <h2 id="faq-title">Частые вопросы</h2>
  <details>
    <summary>Как сжать фото до 200 КБ?</summary>
    <p>Выберите «Другой…» и укажите 0,2 МБ.</p>
  </details>
  <details>
    <summary>Фото отправляются на сервер?</summary>
    <p>Нет. <a href="../foto-v-pdf/">Соберите фото в PDF</a>.</p>
  </details>
</section>`;

test('visible FAQ becomes FAQPage data in the released page', () => {
  const item = allRoutes().find((entry) => entry.route === '/szhat-foto/');
  const source = `<!doctype html><html><head><title>Сжать фото</title><meta name="description" content="Описание инструмента"></head><body><h1>Сжать фотографии</h1>${FAQ_HTML}</body></html>`;
  assert.equal(extractFaq(source).length, 2);

  const html = injectSeo(source, ORIGIN, item);
  const faq = JSON.parse(
    html.match(/id="faq-schema" type="application\/ld\+json">([^<]+)<\/script>/)[1],
  );
  assert.equal(faq['@type'], 'FAQPage');
  assert.equal(faq.inLanguage, 'ru');
  assert.equal(faq.mainEntity.length, 2);
  assert.equal(faq.mainEntity[0].name, 'Как сжать фото до 200 КБ?');
  assert.match(faq.mainEntity[1].acceptedAnswer.text, /Соберите фото в PDF/);

  const page = JSON.parse(
    html.match(/id="site-schema" type="application\/ld\+json">([^<]+)<\/script>/)[1],
  );
  assert.equal(page.description, 'Описание инструмента');
  assert.equal(page.breadcrumb.itemListElement[0].name, 'Все инструменты');
  assert.equal(page.breadcrumb.itemListElement[1].name, 'Сжать фотографии');
});

test('released FAQs match the visible questions and answers on each real page', () => {
  const questions = new Set();
  for (const item of allRoutes()) {
    const source = fs.readFileSync(path.join('dist', cleanRouteToHtml(item.route)), 'utf8');
    const html = injectSeo(source, ORIGIN, item);
    const blocks = [...html.matchAll(/id="faq-schema" type="application\/ld\+json">([^<]+)<\/script>/g)];
    if (!source.includes('class="seo-faq"')) {
      assert.equal(blocks.length, 0, item.route);
      continue;
    }
    const entries = extractFaq(source);
    assert.ok(entries.length >= 2 && entries.length <= 3, item.route);
    assert.equal(blocks.length, 1, item.route);
    const faq = JSON.parse(blocks[0][1]);
    assert.equal(faq['@type'], 'FAQPage');
    assert.equal(faq.inLanguage, item.lang);
    assert.deepEqual(faq.mainEntity.map(q => ({
      question: q.name, answer: q.acceptedAnswer.text,
    })), entries, item.route);
    for (const { question } of entries) {
      assert.ok(!questions.has(question), `${item.route} repeats "${question}"`);
      questions.add(question);
    }
  }
});

test('pages without a visible FAQ do not get FAQPage data', () => {
  const item = allRoutes().find((entry) => entry.route === '/en/merge-pdf/');
  const html = injectSeo(PAGE_HTML, ORIGIN, item);
  assert.equal(html.includes('faq-schema'), false);
});

test('injecting SEO twice keeps one canonical and one FAQ block', () => {
  const item = allRoutes().find((entry) => entry.route === '/en/photos-to-pdf/');
  const source = `<!doctype html><html><head><title>Photos to PDF</title></head><body>${FAQ_HTML}</body></html>`;
  const once = injectSeo(source, ORIGIN, item);
  const twice = injectSeo(once, ORIGIN, item);
  assert.equal((twice.match(/rel="canonical"/g) || []).length, 1);
  assert.equal((twice.match(/id="faq-schema"/g) || []).length, 1);
  assert.equal((twice.match(/rel="alternate"/g) || []).length, 3);
});

test('sitemap and robots use the real origin and all clean URLs', () => {
  const sitemap = buildSitemap(ORIGIN);
  const robots = buildRobots(ORIGIN);

  assert.equal((sitemap.match(/<loc>/g) || []).length, ROUTE_PAIRS.length * 2);
  assert.match(sitemap, /<loc>https:\/\/example\.test\/<\/loc>/);
  assert.match(sitemap, /<loc>https:\/\/example\.test\/en\/subtitle-sync\/<\/loc>/);
  assert.match(sitemap, /<loc>https:\/\/example\.test\/en\/about\/<\/loc>/);
  assert.match(
    sitemap,
    /<loc>https:\/\/example\.test\/en\/video-converter\/<\/loc>/,
  );
  assert.match(sitemap, /<loc>https:\/\/example\.test\/video-v-srt\/<\/loc>/);
  assert.match(
    sitemap,
    /<loc>https:\/\/example\.test\/en\/video-to-srt\/<\/loc>/,
  );
  assert.doesNotMatch(sitemap, /<lastmod>/);
  assert.equal(
    robots,
    'User-agent: *\nAllow: /\n\nSitemap: https://example.test/sitemap.xml\n',
  );
});

test('the generated 404 page is noindex and links both catalogues', () => {
  const html = build404(ORIGIN + '/miniServices');
  assert.ok(html.includes('src="https://example.test/miniServices/miniServices.svg#ru"'));
  assert.ok(html.includes('alt="миниСервисы"'));
  assert.ok(html.includes('url("https://example.test/miniServices/miniServices.svg#ru-still")'));
  assert.ok(html.includes('href="https://example.test/miniServices/favicon.svg"'));
  assert.match(html, /<meta name="robots" content="noindex">/);
  assert.match(html, /href="https:\/\/example\.test\/miniServices\/"/);
  assert.match(html, /href="https:\/\/example\.test\/miniServices\/en\/"/);
  assert.match(html, /href="https:\/\/example\.test\/miniServices\/szhat-foto\/"/);
  assert.equal(html.includes('href="/szhat-foto/"'), false);
});

test('stageRelease keeps an existing non-empty output intact', (t) => {
  const root = tempRoot(t);
  const distDir = path.join(root, 'dist');
  const outDir = path.join(root, 'out');
  writeFakeDist(distDir);
  fs.mkdirSync(outDir);
  const marker = path.join(outDir, 'keep.txt');
  fs.writeFileSync(marker, 'do not delete', 'utf8');

  assert.throws(
    () => stageRelease({ origin: ORIGIN, distDir, outDir }),
    /не пуста/,
  );
  assert.equal(fs.readFileSync(marker, 'utf8'), 'do not delete');
  assert.deepEqual(fs.readdirSync(outDir), ['keep.txt']);
});

test('project-site release uses the Pages subpath throughout', (t) => {
  const root = tempRoot(t);
  const distDir = path.join(root, 'dist');
  const outDir = path.join(root, 'out');
  writeFakeDist(distDir);
  const base = ORIGIN + '/miniServices';
  const result = stageRelease({ origin: ORIGIN, basePath: '/miniServices/', distDir, outDir });
  const sitemap = fs.readFileSync(result.sitemap, 'utf8');
  assert.ok(fs.readFileSync(result.robots, 'utf8').includes(base + '/sitemap.xml'));
  for (const { route, lang, pair } of allRoutes()) {
    const html = fs.readFileSync(path.join(outDir, cleanRouteToHtml(route)), 'utf8');
    assert.ok(sitemap.includes(`<loc>${base}${route}</loc>`));
    assert.ok(html.includes(`rel="canonical" href="${base}${route}"`));
    assert.ok(html.includes(`hreflang="ru" href="${base}${pair.ru}"`));
    assert.ok(html.includes(`hreflang="en" href="${base}${pair.en}"`));
    const schema = JSON.parse(html.match(/type="application\/ld\+json">([^<]+)<\/script>/)[1]);
    assert.equal(schema.url, base + route);
    assert.equal(schema.isPartOf.url, base + '/');
    assert.equal(schema.inLanguage, lang);
  }
});

test('stageRelease validates all source pages before creating output', (t) => {
  const root = tempRoot(t);
  const distDir = path.join(root, 'dist');
  const outDir = path.join(root, 'out');
  writeFakeDist(distDir, { omitRoute: '/en/subtitle-sync/' });

  assert.throws(
    () => stageRelease({ origin: ORIGIN, distDir, outDir }),
    /Не найден маршрут/,
  );
  assert.equal(fs.existsSync(outDir), false);
});

test('stageRelease accepts a new or verified empty output directory', (t) => {
  const root = tempRoot(t);
  const distDir = path.join(root, 'dist');
  const outDir = path.join(root, 'out');
  writeFakeDist(distDir);
  fs.mkdirSync(outDir);

  const result = stageRelease({ origin: ORIGIN, distDir, outDir });

  assert.equal(result.destination, outDir);
  const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
  assert.match(html, /rel="canonical" href="https:\/\/example\.test\/"/);
  const sitemap = fs.readFileSync(path.join(outDir, 'sitemap.xml'), 'utf8');
  assert.doesNotMatch(sitemap, /<lastmod>/);
  assert.equal(fs.existsSync(path.join(outDir, 'robots.txt')), true);
  assert.ok(fs.existsSync(path.join(outDir, '404.html')));
  assert.match(
    fs.readFileSync(path.join(outDir, '404.html'), 'utf8'),
    /<meta name="robots" content="noindex">/,
  );
});
